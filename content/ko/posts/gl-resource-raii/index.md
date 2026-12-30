---
title: "C++ RAII를 활용한 GL Resource Lifecycle 관리"
date: 2026-12-30
draft: false
translationKey: "gl-resource-raii"
description: "Camera Native Processor를 예로 정리한, GL Resource의 해제를 GL Thread에 위임하는 RAII Wrapper 설계"
tags:
  - C++
  - RAII
  - OpenGL ES
  - Android
---

Camera Native Processor의 GL Resource를 예로 들어, 기존 자원 관리 방식의 한계와 RAII를 활용한 개선 방향을 정리했다.

- **문제**: GL Resource는 GL Context에 속하고, Context는 Thread에 연결되어야 쓸 수 있다. 소멸자에서 바로 해제하는 것만으로는 충분하지 않다.
- **방향**: 소멸자는 해제를 요청만 하고, 실제 해제는 GL Thread가 한다.

```text
Wrapper 소멸 (아무 Thread)
  → 삭제 Queue에 등록
  → GL Thread가 Queue 처리
  → glDeleteTextures()
```

코드는 모두 구조를 설명하려고 단순화한 예시다.

## C++의 RAII 패턴

[RAII(Resource Acquisition Is Initialization)](https://en.cppreference.com/w/cpp/language/raii)는 자원의 획득과 해제를 객체의 생명주기에 연결하는 패턴이다. 생성할 때 획득하고, 소멸자에서 해제한다.

- **예외**: 예외가 발생해 Scope를 벗어나도 자원을 정리한다.
- **조기 return**: 해제 코드를 건너뛰는 실수를 막는다.
- **소유권**: 누가 자원을 해제하는지 분명해진다.
- **일관성**: 자원 관리 코드의 형태가 같아진다.

Native Memory, Mutex, File Handle 등 다양한 자원에 적용할 수 있다.

## GL Resource가 다른 점 - Context와 Thread

GL API는 호출한 Thread의 Current Context에 적용된다. Context는 함수 인자로 넘기지 않고 [Thread-local storage를 통해 접근한다](https://source.android.com/docs/core/graphics/arch-egl-opengl).

- **Thread에 묶임**: `eglMakeCurrent()`는 Context를 [호출한 Thread에 연결한다](https://registry.khronos.org/EGL/sdk/docs/man/html/eglMakeCurrent.xhtml).
- **동시 사용 불가**: 다른 Thread에서 이미 Current인 Context를 연결하려 하면 `EGL_BAD_ACCESS` 오류가 발생한다.
- **해제도 GL 작업**: 생성과 사용뿐 아니라 삭제할 때도 알맞은 Context가 Current여야 한다.

이 글은 GL Thread 하나가 Context 하나를 계속 Current로 유지하는 구조를 기준으로 한다.

### 일반적인 RAII의 한계

일반적인 RAII는 소멸자가 실행되는 그 Thread에서 자원을 해제한다. Java Thread에서 Native Processor를 종료하면 문제가 생길 수 있다.

```text
Java Thread에서 close()
  → JNI
  → Processor 소멸자 (Java Thread에서 실행)
  → glDeleteTextures() (GL Context가 Current가 아님)
```

- **Current Context가 없을 때**: 삭제가 되지 않아 자원이 남을 수 있다.
- **다른 Context가 Current일 때**: 그 Context에 있는 같은 ID의 Resource를 지울 수 있다.

**객체가 소멸하는 시점과 GL Resource를 해제할 수 있는 시점이 일치하지 않는다.**

## 기존 방식 - GL Thread에서 명시적으로 해제

GL Thread에 해제 작업을 직접 전달하는 방식이다. `invoke()`는 작업이 끝날 때까지 기다린다고 가정한다.

```cpp
void Processor::release() {
    glThread.invoke([this]() {
        glDeleteTextures(1, &texture);
        glDeleteBuffers(1, &buffer);
        glDeleteProgram(program);
    });
}
```

올바른 Thread에서 해제할 수 있다는 장점이 있다. 하지만 `release()`를 개발자가 직접 호출해야 한다.

### 해제 호출 누락

```cpp
void process() {
    Processor processor;
    processor.initialize();

    if (someCondition()) {
        return;  // release()를 건너뛴다
    }

    processor.release();
}
```

조기 return이나 예외가 발생하면 `release()`가 호출되지 않는다.

### 새 Resource의 해제 코드 누락

```cpp
void Processor::release() {
    glThread.invoke([this]() {
        glDeleteTextures(1, &texture);
        glDeleteBuffers(1, &buffer);
        // 새로 추가한 framebuffer의 해제를 빠뜨렸다
    });
}
```

생성 코드와 해제 코드가 떨어져 있어, Resource를 추가할 때마다 누락이나 중복 해제가 생길 수 있다.

### 개발자가 직접 보장해야 하는 것

1. 모든 GL Resource의 해제 코드가 실행될 것
2. 해제 작업이 올바른 GL Thread에서 수행될 것

자원 해제의 정확성이 개발자의 호출과 실행 순서에 의존한다.

## RAII 적용 - 소멸자는 요청, GL Thread는 해제

| 역할 | 담당 |
| --- | --- |
| Resource 소유 | GL Resource Wrapper |
| 해제 요청 | Wrapper의 소멸자 |
| 실제 해제 | GL Thread |

### GL Resource Wrapper

Texture를 소유하는 Wrapper다. GL Thread에서 만든 Texture의 ID를 넘겨받는다.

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

- **소멸자**: GL API를 직접 호출하지 않는다. 어느 Thread에서 소멸해도 된다.
- **복사 금지**: 복사된 객체가 같은 ID의 삭제를 두 번 요청하는 것을 막는다.
- **이동 생성만 허용**: 소유권을 넘긴 쪽의 ID를 `0`으로 바꿔 한 번만 요청하게 한다. 이동 대입까지 지원하려면 기존 ID의 삭제를 먼저 요청해야 한다.
- **다른 Resource**: Buffer, Framebuffer, Program의 Wrapper도 같은 형태로 만든다. 삭제 함수가 다르므로 Queue를 종류별로 두거나 종류와 ID를 함께 저장한다.

### 삭제 Queue

등록하는 Thread와 처리하는 Thread가 다르므로 Queue를 Mutex로 보호한다.

```cpp
void GLThread::enqueueDeleteTexture(GLuint id) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        deleteQueue_.push_back(id);
    }
    condition_.notify_one();
}

// GL Thread에서만 호출한다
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

- **`swap`**: 잠금 안에서는 목록만 꺼내고, GL API는 잠금 밖에서 호출한다. 해제를 요청하는 Thread가 GL 작업을 기다리지 않는다.
- **실행 위치**: GL Context가 Current인 GL Thread에서만 실제로 해제한다.

### 달라진 점

| 구분 | 기존 방식 | RAII 적용 |
| --- | --- | --- |
| 해제 요청 | 명시적인 `release()` | Wrapper 소멸자 |
| 해제 누락 | 호출 경로에 따라 발생 가능 | 소멸하면 자동으로 요청 |
| 실제 해제 위치 | GL Thread | GL Thread |
| 소유권 | Processor 중심의 수동 관리 | Resource Wrapper 중심 |

**Wrapper의 소멸이 GL Resource의 해제 완료를 뜻하지는 않는다.** 실제 해제는 GL Thread가 Queue를 처리할 때 이루어진다.

## Processor의 전체 Lifecycle

### 자원별 해제 방식

| 자원 | 해제 방식 |
| --- | --- |
| Native Memory | 일반적인 RAII(`std::unique_ptr` 등) |
| Mutex 잠금 | `std::lock_guard` 등의 RAII |
| GL Resource | GL Thread에 해제를 위임하는 RAII Wrapper |
| GL Thread | 종료 신호와 Join을 `GLThread` 소멸자에 명시적으로 구현 |

### 종료 순서

1. 신규 작업 요청 차단
2. 진행 중인 Processing 작업 종료
3. GL Resource Wrapper 정리
4. GL Thread에서 삭제 Queue 처리
5. GL Context 정리
6. GL Thread 종료 및 Join
7. Native Processor 소멸 완료

GL Thread가 종료되기 전에 모든 GL Resource의 해제가 끝나야 한다.

### 멤버 선언 순서로 표현하기

C++은 소멸자 본문을 실행한 뒤 멤버를 [선언의 역순으로 소멸시킨다](https://en.cppreference.com/w/cpp/language/destructor). GL Thread를 Wrapper보다 먼저 선언하면 Wrapper가 먼저 소멸한다.

```cpp
class Processor {
public:
    ~Processor() {
        stopAcceptingRequests();  // 1
        waitForProcessing();      // 2
    }

private:
    GLThread glThread_;  // 나중에 소멸: 4, 5, 6
    Texture texture_;    // 먼저 소멸: 3
};
```

Queue 처리부터 Join까지는 `GLThread`가 맡는다.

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
        processDeleteQueue();  // 4. 종료할 때도 한 번 더 처리한다
    }

    destroyContext();  // 5
}
```

- **`thread_` 선언 위치**: `GLThread`의 멤버 중 마지막에 선언한다. 먼저 선언하면 `run()`이 아직 생성되지 않은 Mutex나 Queue에 접근할 수 있다.
- **생략한 것**: 렌더링 같은 일반 GL 작업의 처리는 뺐다. 작업 Queue를 따로 둔다면, 해당 ID를 쓰는 작업이 끝난 뒤에 Wrapper를 소멸시켜야 한다.

### Thread Lifecycle에서 지킬 것

RAII가 자원 해제를 자동화해도 Thread의 종료까지 저절로 보장하지는 않는다.

- **호출 차단**: Processor를 소멸시키기 전에 JNI 계층에서 새 호출을 막고, 진행 중인 호출이 끝나기를 기다린다. 소멸 중인 객체를 다른 Thread가 호출하는 것은 소멸자 안에서 막을 수 없다.
- **수명**: GL Thread가 Resource Wrapper보다 오래 유지되어야 한다. Wrapper가 `GLThread`를 참조로 가지고 있기 때문이다.
- **Queue**: 종료 과정에서 삭제 Queue를 모두 처리한다.
- **Context**: 모든 GL API 작업이 끝난 뒤에 해제한다.
- **Join**: 종료가 끝난 것을 확인한다. Join하지 않은 `std::thread`가 소멸하면 [`std::terminate()`가 호출된다](https://en.cppreference.com/w/cpp/thread/thread/~thread).
- **소멸 위치**: Processor를 GL Thread에서 소멸시키지 않는다. 자기 자신을 Join할 수 없다.

## 마무리

일반적인 C++ 자원은 RAII만으로 생명주기를 관리할 수 있다. GL Resource처럼 특정 Context에 속하고 정해진 Thread에서 다뤄야 하는 자원은 Wrapper가 소멸할 때 알맞은 Thread에 해제를 위임하는 구조로 확장할 수 있다.

**결국 중요한 것은 자원마다 적절한 소유권과 해제 조건을 정의하는 것이다.** 명시적인 호출 대신 객체의 생명주기에 해제를 연결하면, 개발자의 실수를 줄이고 코드 구조로 자원 정리를 보장하는 설계에 가까워질 수 있다.
