---
title: "Managing the GL Resource Lifecycle with C++ RAII"
date: 2026-12-30
draft: false
translationKey: "gl-resource-raii"
description: "Designing an RAII wrapper that delegates GL resource release to the GL thread, using a Camera Native Processor as the example."
tags:
  - C++
  - RAII
  - OpenGL ES
  - Android
---

Using the GL resources of a Camera Native Processor as an example, this post covers the limits of the existing way of managing them and how RAII can improve it.

- **Problem**: a GL resource belongs to a GL context, and a context has to be bound to a thread before it can be used. Releasing the resource directly in a destructor is not enough.
- **Direction**: the destructor only requests the release. The GL thread performs it.

```text
Wrapper is destroyed (any thread)
  → added to the delete queue
  → the GL thread processes the queue
  → glDeleteTextures()
```

All of the code here is simplified to explain the structure.

## The RAII Pattern in C++

[RAII (Resource Acquisition Is Initialization)](https://en.cppreference.com/w/cpp/language/raii) ties acquiring and releasing a resource to the lifetime of an object. The resource is acquired on construction and released in the destructor.

- **Exceptions**: the resource is cleaned up even when an exception causes control to leave the scope.
- **Early returns**: the release code cannot be skipped by mistake.
- **Ownership**: it is clear who releases the resource.
- **Consistency**: resource management code takes the same shape everywhere.

It applies to many kinds of resources, including native memory, mutexes, and file handles.

## What Makes GL Resources Different — Context and Thread

GL API calls apply to the current context of the calling thread. The context is not passed as a function argument but [accessed through thread-local storage](https://source.android.com/docs/core/graphics/arch-egl-opengl).

- **Bound to a thread**: `eglMakeCurrent()` [binds a context to the calling thread](https://registry.khronos.org/EGL/sdk/docs/man/html/eglMakeCurrent.xhtml).
- **No simultaneous use**: trying to bind a context that is already current on another thread produces an `EGL_BAD_ACCESS` error.
- **Releasing is GL work too**: the right context must be current not only for creation and use, but also for deletion.

This post assumes a structure where a single GL thread keeps a single context current the whole time.

### Limits of Ordinary RAII

Ordinary RAII releases the resource on whichever thread runs the destructor. This can cause problems when a Java thread shuts down the Native Processor.

```text
close() on a Java thread
  → JNI
  → Processor destructor (runs on the Java thread)
  → glDeleteTextures() (the GL context is not current)
```

- **When there is no current context**: the deletion may not happen, leaving the resource behind.
- **When a different context is current**: a resource with the same ID in that context may be deleted instead.

**The moment an object is destroyed and the moment its GL resource can be released do not line up.**

## The Existing Approach — Releasing Explicitly on the GL Thread

This approach hands the release work directly to the GL thread. Assume that `invoke()` waits until the work is finished.

```cpp
void Processor::release() {
    glThread.invoke([this]() {
        glDeleteTextures(1, &texture);
        glDeleteBuffers(1, &buffer);
        glDeleteProgram(program);
    });
}
```

The advantage is that resources are released on the right thread. The catch is that the developer has to call `release()`.

### Missing the Release Call

```cpp
void process() {
    Processor processor;
    processor.initialize();

    if (someCondition()) {
        return;  // skips release()
    }

    processor.release();
}
```

With an early return or an exception, `release()` is never called.

### Missing the Release Code for a New Resource

```cpp
void Processor::release() {
    glThread.invoke([this]() {
        glDeleteTextures(1, &texture);
        glDeleteBuffers(1, &buffer);
        // forgot to release the newly added framebuffer
    });
}
```

The creation code and the release code live apart, so every added resource is a chance for a missed or duplicate release.

### What the Developer Has to Guarantee

1. The release code runs for every GL resource
2. The release work runs on the right GL thread

Whether resources are released correctly depends on the developer's calls and their order.

## Applying RAII — The Destructor Requests, the GL Thread Releases

| Role | Handled by |
| --- | --- |
| Owning the resource | GL resource wrapper |
| Requesting the release | The wrapper's destructor |
| Performing the release | GL thread |

### GL Resource Wrapper

This wrapper owns a texture. It takes the ID of a texture created on the GL thread.

```cpp
class Texture {
public:
    Texture(GLThread& thread, GLuint id)
        : glThread_(thread), id_(id) {}

    ~Texture() {
        if (id_ != 0) {
            glThread_.enqueueDeleteTexture(id_);
        }
    }

    Texture(const Texture&) = delete;
    Texture& operator=(const Texture&) = delete;

    Texture(Texture&& other) noexcept
        : glThread_(other.glThread_), id_(std::exchange(other.id_, 0)) {}

    GLuint id() const { return id_; }

private:
    GLThread& glThread_;
    GLuint id_ = 0;
};
```

- **Destructor**: it never calls the GL API directly, so the object can be destroyed on any thread.
- **No copying**: this prevents a copied object from requesting deletion of the same ID twice.
- **Move construction only**: the ID on the side giving up ownership is set to `0`, so deletion is requested only once. Supporting move assignment as well would require requesting deletion of the existing ID first.
- **Other resources**: wrappers for buffers, framebuffers, and programs take the same shape. Their delete functions differ, so either keep one queue per type or store the type together with the ID.

### Delete Queue

The threads that add to the queue differ from the thread that processes it, so a mutex protects the queue.

```cpp
void GLThread::enqueueDeleteTexture(GLuint id) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        deleteQueue_.push_back(id);
    }
    condition_.notify_one();
}

// Called only on the GL thread
void GLThread::processDeleteQueue() {
    std::vector<GLuint> ids;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        ids.swap(deleteQueue_);
    }

    if (!ids.empty()) {
        glDeleteTextures(static_cast<GLsizei>(ids.size()), ids.data());
    }
}
```

- **`swap`**: the lock is held only while taking the list out, and the GL API is called after releasing it. Threads requesting a release do not wait for GL work.
- **Where it runs**: the actual release happens only on the GL thread, where the GL context is current.

### What Changed

| | Existing approach | With RAII |
| --- | --- | --- |
| Release request | Explicit `release()` | Wrapper destructor |
| Missed release | Possible, depending on the call path | Requested automatically on destruction |
| Where the release happens | GL thread | GL thread |
| Ownership | Managed manually, centered on the Processor | Centered on resource wrappers |

**Destroying the wrapper does not mean the GL resource has been released.** The actual release happens when the GL thread processes the queue.

## The Full Processor Lifecycle

### How Each Resource Is Released

| Resource | How it is released |
| --- | --- |
| Native memory | Ordinary RAII (`std::unique_ptr` and so on) |
| Mutex lock | RAII such as `std::lock_guard` |
| GL resource | RAII wrapper that delegates the release to the GL thread |
| GL thread | Stop signal and join implemented explicitly in the `GLThread` destructor |

### Shutdown Order

1. Block new work requests
2. Finish the processing work in progress
3. Destroy the GL resource wrappers
4. Process the delete queue on the GL thread
5. Clean up the GL context
6. Stop and join the GL thread
7. Finish destroying the Native Processor

Every GL resource must be released before the GL thread stops.

### Expressing the Order through Member Declarations

C++ runs the destructor body and then destroys members [in reverse order of declaration](https://en.cppreference.com/w/cpp/language/destructor). Declaring the GL thread before the wrappers means the wrappers are destroyed first.

```cpp
class Processor {
public:
    ~Processor() {
        stopAcceptingRequests();  // 1
        waitForProcessing();      // 2
    }

private:
    GLThread glThread_;  // destroyed later: 4, 5, 6
    Texture texture_;    // destroyed first: 3
};
```

`GLThread` handles everything from processing the queue to joining.

```cpp
GLThread::~GLThread() {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        stopping_ = true;
    }
    condition_.notify_one();
    thread_.join();  // 6
}

void GLThread::run() {
    createContext();

    bool running = true;
    while (running) {
        {
            std::unique_lock<std::mutex> lock(mutex_);
            condition_.wait(lock, [this] {
                return stopping_ || !deleteQueue_.empty();
            });
            running = !stopping_;
        }
        processDeleteQueue();  // 4. runs once more on shutdown
    }

    destroyContext();  // 5
}
```

- **Where to declare `thread_`**: declare it last among the members of `GLThread`. If it comes earlier, `run()` may access a mutex or queue that has not been constructed yet.
- **What is left out**: handling of general GL work such as rendering. If there is a separate work queue, destroy a wrapper only after the work using its ID has finished.

### Rules for the Thread Lifecycle

Even though RAII automates releasing resources, it does not by itself guarantee that the thread shuts down.

- **Block new calls**: before destroying the Processor, stop accepting new calls in the JNI layer and wait for calls in progress to finish. The destructor itself cannot stop another thread from calling into an object that is being destroyed.
- **Lifetime**: the GL thread must outlive the resource wrappers, because each wrapper holds a reference to `GLThread`.
- **Queue**: process the entire delete queue during shutdown.
- **Context**: release it only after all GL API work has finished.
- **Join**: confirm that shutdown has finished. Destroying a `std::thread` that has been neither joined nor detached [calls `std::terminate()`](https://en.cppreference.com/w/cpp/thread/thread/~thread).
- **Where to destroy**: do not destroy the Processor on the GL thread. A thread cannot join itself.

## Closing Thoughts

For ordinary C++ resources, RAII alone is enough to manage their lifetime. For resources like GL resources, which belong to a specific context and must be handled on a specific thread, the idea can be extended so that destroying the wrapper delegates the release to the right thread.

**What matters in the end is defining the right ownership and release conditions for each resource.** Tying the release to an object's lifetime instead of an explicit call can reduce developer mistakes and bring the code closer to a design whose structure guarantees cleanup.
