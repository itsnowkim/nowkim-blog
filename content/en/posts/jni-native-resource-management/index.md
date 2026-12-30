---
title: "Managing Resources across Java, JNI, and Native C++"
date: 2026-12-30
draft: false
translationKey: "jni-native-resource-management"
description: "How Java, JNI, and C++ each manage resources and what each layer is responsible for, using a camera application's Native Processor as the example."
tags:
  - Android
  - Java
  - JNI
  - C++
---

Using the Native Processor of a camera application as an example, this post covers how Java, JNI, and C++ each manage resources and what each layer is responsible for.

- **Java**: the garbage collector (GC) manages the memory of objects.
- **C++**: the developer manages the ownership and lifetime of resources directly.
- **JNI (Java Native Interface)**: connects the two environments. The lifetimes of Java objects and native resources do not always match.

This is the structure covered in this post.

```text
Java   creates and uses the Processor, requests its shutdown
  → JNI   converts types and forwards calls
  → C++   owns and releases native resources
```

## Resource Management in Java — GC and `close()`

### What the GC Manages

- **Target**: the memory of objects allocated on the heap
- **Condition**: an object becomes eligible for collection once running code can no longer reach it.
- **Timing**: the JVM decides when the memory is actually reclaimed.

### What Not to Leave to the GC

External resources such as files, sockets, and database connections have a lifetime separate from the memory of the Java object. They should be released explicitly with `close()` rather than left to the GC.

In Java, `AutoCloseable` and `try-with-resources` handle this. `close()` is called on leaving the block, even when an exception is thrown.

```java
try (FileInputStream input = new FileInputStream(path)) {
    // use input
}
```

## Resource Management in JNI — References and Release

### Java Heap and Native Memory

| Target | Managed by |
| --- | --- |
| Java objects | The JVM's GC |
| Memory and objects allocated directly in native code | C++ code |

**Native resources are not released automatically when the references to a Java object are gone.** Even if the Java object holds the address of a native object in a `long` field, it is just a number to the GC.

### JNI References

| Type | Valid for | Release |
| --- | --- | --- |
| Local reference | The duration of the native method call | Automatic on return. `DeleteLocalRef` if needed |
| Global reference | Until released explicitly | `DeleteGlobalRef` |
| Weak global reference | Until released explicitly, though the GC may collect the object it refers to | `DeleteWeakGlobalRef` |

A few things to watch out for:

- **Loops**: when creating many local references, it is [better to release them explicitly](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/design.html#global-and-local-references), even before the method returns.
- **Native threads**: on a thread attached with `AttachCurrentThread`, local references [are not released automatically until the thread detaches](https://developer.android.com/training/articles/perf-jni).
- **Weak global references**: do not use them directly. [Get a strong reference and check it for `NULL` first](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/functions.html#weak-global-references), using `NewLocalRef` or `NewGlobalRef`.

### Get and Release

A resource obtained with one of the Get functions is released with the matching Release function.

| Acquire | Release |
| --- | --- |
| `GetStringUTFChars()` | `ReleaseStringUTFChars()` |
| `GetByteArrayElements()` | `ReleaseByteArrayElements()` |

- **Copies too**: [Release must be called](https://developer.android.com/training/articles/perf-jni) even when the Get function returned a copy.
- **Handling failure**: if Get fails and returns `NULL`, do not call Release.

JNI provides the rules, but following them is up to the native code.

## Resource Management in C++ — RAII

### The Problem with Manual Management

In the code below, returning partway through leaks `buffer`.

```cpp
bool process(std::size_t size) {
    auto* buffer = new std::uint8_t[size];

    if (!prepare(buffer, size)) {
        return false;  // skips delete[]
    }

    delete[] buffer;
    return true;
}
```

- **Early returns and exceptions**: the release code is skipped and the resource leaks.
- **Double free**: freeing memory that has already been freed is undefined behavior and can corrupt the heap or crash the program.

### Tying Resources to Object Lifetime

[RAII (Resource Acquisition Is Initialization)](https://en.cppreference.com/w/cpp/language/raii) is a pattern that ties the lifetime of a resource to the lifetime of an object.

```text
Object created → resource acquired → scope ends → destructor called → resource released
```

With the same code rewritten to use `std::unique_ptr`, the memory is released no matter how the function exits.

```cpp
bool process(std::size_t size) {
    auto buffer = std::make_unique<std::uint8_t[]>(size);
    return prepare(buffer.get(), size);
}
```

| Tool | What it manages |
| --- | --- |
| `std::unique_ptr` | An object with a single owner |
| `std::shared_ptr` | An object with shared ownership |
| `std::lock_guard` | A mutex lock |

### Applying It to JNI Resources

RAII can also tie a Get call to its Release. The example below is for when the array is only read.

```cpp
class ScopedByteArray {
public:
    ScopedByteArray(JNIEnv* env, jbyteArray array)
        : env_(env),
          array_(array),
          data_(env->GetByteArrayElements(array, nullptr)) {}

    ~ScopedByteArray() {
        if (data_ != nullptr) {
            env_->ReleaseByteArrayElements(array_, data_, JNI_ABORT);
        }
    }

    ScopedByteArray(const ScopedByteArray&) = delete;
    ScopedByteArray& operator=(const ScopedByteArray&) = delete;

    const jbyte* data() const { return data_; }

private:
    JNIEnv* env_;
    jbyteArray array_;
    jbyte* data_;
};
```

- **`JNI_ABORT`**: if the buffer is a copy, it is freed without writing changes back to the original. If the values were modified, use `0`.
- **Checking for failure**: if Get fails, `data()` returns `nullptr`, so check it before use.
- **No copying**: this prevents a copied object from releasing the same resource twice.

## Separating Responsibilities by Layer — Native Processor

| Layer | Role | Resource management responsibility |
| --- | --- | --- |
| Java | Connects the application and the Processor | Requests creation and shutdown of the Processor |
| JNI | Interface between Java and native code | Converts types and forwards calls |
| C++ | Implements the Native Processor | Owns and releases native resources |

Java and JNI do not need to know how resources are managed inside the native code. The code below is simplified to explain this structure.

### Java — Requesting Creation and Shutdown

```java
package com.example.camera;

public final class NativeProcessor implements AutoCloseable {
    static {
        System.loadLibrary("processor");
    }

    private long handle;

    public NativeProcessor() {
        handle = nativeCreate();
        if (handle == 0) {
            throw new IllegalStateException("Failed to create Processor");
        }
    }

    @Override
    public synchronized void close() {
        if (handle == 0) {
            return;
        }
        nativeDestroy(handle);
        handle = 0;
    }

    private static native long nativeCreate();
    private static native void nativeDestroy(long handle);
}
```

- **`handle`**: the address of the C++ object. Java only stores the value and does not interpret it.
- **`close()`**: releases only once, even if called several times. If it is never called, the Processor is not released even after the Java object is collected.
- **`synchronized`**: prevents a double release when two threads call `close()` at the same time. Any method added later, such as one for processing frames, must also check `handle` under the same lock.

Because it implements `AutoCloseable`, `NativeProcessor` also works with `try-with-resources`.

```java
try (NativeProcessor processor = new NativeProcessor()) {
    // use processor
}  // close() is called here
```

- **Used only within one block**: use `try-with-resources`. There is no way to forget the `close()` call.
- **Kept in a field for longer use**: `try-with-resources` does not fit, because it releases the Processor as soon as the block ends. Call `close()` yourself when the owning object shuts down.

### JNI — Converting Types and Forwarding Calls

```cpp
extern "C" JNIEXPORT jlong JNICALL
Java_com_example_camera_NativeProcessor_nativeCreate(JNIEnv*, jclass) {
    try {
        return reinterpret_cast<jlong>(new Processor());
    } catch (...) {
        return 0;
    }
}

extern "C" JNIEXPORT void JNICALL
Java_com_example_camera_NativeProcessor_nativeDestroy(
        JNIEnv*, jclass, jlong handle) {
    delete reinterpret_cast<Processor*>(handle);
}
```

- **`new` and `delete`**: Java's requests determine the Processor's lifetime, so these remain only at this boundary.
- **Exceptions**: C++ exceptions [must not be thrown across the JNI boundary into Java](https://developer.android.com/training/articles/perf-jni). They are caught here and turned into `0`, and Java throws its own exception.

### C++ — Owning and Releasing Resources

```cpp
class Processor {
public:
    Processor() : buffer_(std::make_unique<Buffer>()) {}

private:
    std::unique_ptr<Buffer> buffer_;
};
```

When the Processor is destroyed, `buffer_` is released with it. Adding more internal resources does not change the Java or JNI code.

The shutdown flow looks like this.

```text
Java close()
  → JNI nativeDestroy()
  → C++ Processor destructor
  → resources owned by its members are released
```

## Closing Thoughts

**Java's GC manages the memory of Java objects, but it does not manage the lifetime of native resources.** That is why I kept Java and JNI as thin interface layers and had C++ manage the ownership and lifetime of native resources.

Ordinary native resources can be managed safely with RAII. However, resources tied to a specific thread and context, such as GL resources, need some extra consideration.

In the next post, I plan to look at what makes GL resources different and how to use RAII to clean them up safely in a GL thread environment as well.
