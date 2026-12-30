---
title: "Java, JNI, C++ Native 환경에서의 자원 관리"
date: 2026-12-30
draft: false
translationKey: "jni-native-resource-management"
description: "Camera Application의 Native Processor를 예로 정리한 Java, JNI, C++ 계층별 자원 관리 방식과 책임"
tags:
  - Android
  - Java
  - JNI
  - C++
---

Camera Application에서 사용하는 Native Processor를 예로 들어, Java, JNI, C++ 각 계층의 자원 관리 방식과 책임을 정리했다.

- **Java**: Garbage Collector(GC)가 객체의 메모리를 관리한다.
- **C++**: 개발자가 자원의 소유권과 생명주기를 직접 관리한다.
- **JNI(Java Native Interface)**: 두 환경을 연결한다. 이때 Java 객체와 Native 자원의 생명주기가 항상 일치하지는 않는다.

이 글에서 다루는 구조는 아래와 같다.

```text
Java   생성, 사용, 종료 요청
  → JNI   타입 변환, 호출 전달
  → C++   Native 자원의 소유와 해제
```

## Java의 자원 관리 - GC와 `close()`

### GC가 관리하는 것

- **대상**: Heap에 할당된 객체의 메모리
- **조건**: 실행 중인 코드에서 더 이상 도달할 수 없는 객체가 수거 대상이 된다.
- **시점**: 실제 회수 시점은 JVM이 결정한다.

### GC에 맡기면 안 되는 것

File, Socket, Database Connection 같은 외부 자원은 Java 객체의 메모리와 별도의 생명주기를 가진다. GC에 의존하지 않고 `close()`로 명시적으로 해제해야 한다.

Java에서는 `AutoCloseable`과 `try-with-resources`를 쓴다. 블록을 벗어나면 예외가 발생해도 `close()`가 호출된다.

```java
try (FileInputStream input = new FileInputStream(path)) {
    // input 사용
}
```

## JNI의 자원 관리 - Reference와 Release

### Java Heap과 Native 메모리

| 대상 | 관리 주체 |
| --- | --- |
| Java 객체 | JVM의 GC |
| Native에서 직접 할당한 메모리와 객체 | C++ 코드 |

**Java 객체의 참조가 사라져도 Native 자원이 자동으로 해제되지는 않는다.** Java 객체가 Native 객체의 주소를 `long` 필드에 가지고 있어도, GC에게는 그저 숫자다.

### JNI Reference

| 종류 | 유효 범위 | 해제 |
| --- | --- | --- |
| Local Reference | Native Method 호출 범위 | 반환되면 자동 해제. 필요하면 `DeleteLocalRef` |
| Global Reference | 명시적으로 해제할 때까지 | `DeleteGlobalRef` |
| Weak Global Reference | 명시적으로 해제할 때까지. 단, 참조 대상은 GC가 수거할 수 있음 | `DeleteWeakGlobalRef` |

주의할 점은 아래와 같다.

- **반복문**: Local Reference를 많이 만들면 반환 전이라도 [직접 해제하는 편이 좋다](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/design.html#global-and-local-references).
- **Native Thread**: `AttachCurrentThread`로 연결한 Thread에서는 [detach할 때까지 Local Reference가 자동으로 해제되지 않는다](https://developer.android.com/training/articles/perf-jni).
- **Weak Global Reference**: 바로 쓰지 않는다. `NewLocalRef`나 `NewGlobalRef`로 [강한 참조를 얻고 `NULL`인지 확인한 뒤 사용한다](https://docs.oracle.com/en/java/javase/21/docs/specs/jni/functions.html#weak-global-references).

### Get과 Release

Get 계열 함수로 얻은 자원은 대응되는 Release 함수로 해제한다.

| 획득 | 해제 |
| --- | --- |
| `GetStringUTFChars()` | `ReleaseStringUTFChars()` |
| `GetByteArrayElements()` | `ReleaseByteArrayElements()` |

- **복사본도 해제**: Get 함수가 복사본을 돌려준 경우에도 [Release를 호출해야 한다](https://developer.android.com/training/articles/perf-jni).
- **실패 처리**: Get이 실패해 `NULL`을 돌려주면 Release를 호출하지 않는다.

JNI가 규칙을 제공하지만, 지키는 것은 Native 코드의 몫이다.

## C++의 자원 관리 - RAII

### 수동 관리의 문제

아래 코드는 중간에 반환하면 `buffer`가 누수된다.

```cpp
bool process(std::size_t size) {
    auto* buffer = new std::uint8_t[size];

    if (!prepare(buffer, size)) {
        return false;  // delete[]를 건너뛴다
    }

    delete[] buffer;
    return true;
}
```

- **조기 return·예외**: 해제 코드를 건너뛰어 자원이 누수된다.
- **중복 해제**: 이미 해제한 메모리를 다시 해제해 잘못된 메모리 접근으로 이어진다.

### 객체의 생명주기에 자원 묶기

[RAII(Resource Acquisition Is Initialization)](https://en.cppreference.com/w/cpp/language/raii)는 자원의 생명주기를 객체의 생명주기에 연결하는 패턴이다.

```text
객체 생성 → 자원 획득 → Scope 종료 → 소멸자 호출 → 자원 해제
```

같은 코드를 `std::unique_ptr`로 바꾸면 어느 경로로 나가도 메모리가 해제된다.

```cpp
bool process(std::size_t size) {
    auto buffer = std::make_unique<std::uint8_t[]>(size);
    return prepare(buffer.get(), size);
}
```

| 도구 | 관리하는 것 |
| --- | --- |
| `std::unique_ptr` | 단독으로 소유하는 객체 |
| `std::shared_ptr` | 여러 곳에서 함께 소유하는 객체 |
| `std::lock_guard` | Mutex 잠금 |

### JNI 자원에도 적용하기

Get과 Release의 짝도 RAII로 묶을 수 있다. 아래는 배열을 읽기만 할 때 쓰는 예시다.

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

- **`JNI_ABORT`**: 복사본이면 변경 내용을 원본에 반영하지 않고 버퍼만 해제한다. 값을 수정했다면 `0`을 쓴다.
- **실패 확인**: Get이 실패하면 `data()`가 `nullptr`을 돌려주므로 쓰기 전에 확인한다.
- **복사 금지**: 복사된 객체가 같은 자원을 두 번 해제하는 것을 막는다.

## 계층별 책임 분리 - Native Processor

| 계층 | 역할 | 자원 관리 책임 |
| --- | --- | --- |
| Java | Application과 Processor 연결 | Processor 생성 및 종료 요청 |
| JNI | Java와 Native 간 인터페이스 | 타입 변환 및 호출 전달 |
| C++ | Native Processor 구현 | Native 자원의 소유 및 해제 |

Java와 JNI는 Native 내부의 구체적인 자원 관리 방식을 알 필요가 없다. 아래 코드는 이 구조를 설명하려고 단순화한 예시다.

### Java - 생성과 종료 요청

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
            throw new IllegalStateException("Processor 생성 실패");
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

- **`handle`**: C++ 객체의 주소다. Java는 값을 해석하지 않고 보관만 한다.
- **`close()`**: 여러 번 호출해도 한 번만 해제한다. 호출하지 않으면 Java 객체가 수거돼도 Processor는 해제되지 않는다.
- **`synchronized`**: 두 Thread가 동시에 `close()`를 호출해도 중복 해제되지 않게 한다. 프레임 처리 같은 메서드를 추가할 때도 같은 잠금 안에서 `handle`을 확인해야 한다.

`AutoCloseable`을 구현했으므로 `NativeProcessor`도 `try-with-resources`로 쓸 수 있다.

```java
try (NativeProcessor processor = new NativeProcessor()) {
    // processor 사용
}  // 여기서 close()가 호출된다
```

- **한 블록 안에서만 쓸 때**: `try-with-resources`를 쓴다. `close()` 호출을 빠뜨릴 일이 없다.
- **필드에 두고 오래 쓸 때**: 블록이 끝나면 바로 해제되므로 `try-with-resources`가 맞지 않는다. 소유한 객체가 종료될 때 `close()`를 직접 호출한다.

### JNI - 타입 변환과 호출 전달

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

- **`new`와 `delete`**: Processor의 수명은 Java의 요청에 따라 정해지므로 이 경계에만 남긴다.
- **예외**: C++ 예외는 [JNI 경계를 넘어 Java로 던지면 안 된다](https://developer.android.com/training/articles/perf-jni). 여기서 잡아 `0`으로 바꾸고, Java가 예외를 던진다.

### C++ - 자원의 소유와 해제

```cpp
class Processor {
public:
    Processor() : buffer_(std::make_unique<Buffer>()) {}

private:
    std::unique_ptr<Buffer> buffer_;
};
```

Processor가 소멸하면 `buffer_`도 함께 해제된다. 내부 자원이 늘어나도 Java와 JNI 코드는 바뀌지 않는다.

종료 흐름은 아래와 같다.

```text
Java close()
  → JNI nativeDestroy()
  → C++ Processor 소멸자
  → 멤버가 소유한 자원 해제
```

## 마무리

**Java의 GC는 Java 객체의 메모리를 관리하지만, Native 자원의 생명주기까지 보장하지 않는다.** 그래서 Java와 JNI는 얇은 인터페이스 계층으로 유지하고, Native 자원의 소유권과 생명주기는 C++에서 관리하도록 구성했다.

일반적인 Native 자원은 RAII로 안전하게 관리할 수 있다. 하지만 GL Resource처럼 특정 Thread와 Context에 종속되는 자원은 추가로 고려할 것이 있다.

다음 글에서는 GL Resource의 특수성을 살펴보고, RAII를 활용해 GL Thread 환경에서도 안전하게 자원을 정리하는 방법을 다루려 한다.
