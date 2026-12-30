---
title: "집 PC의 Claude Code에 일 맡기기: 원격 작업 허브 만들기"
date: 2026-12-30
draft: false
translationKey: "remote-work-hub"
description: "집 Windows PC에서 Claude Code가 일하고, 결과 확인과 승인은 밖에서 하는 구조를 만들어 가는 과정"
tags:
  - Claude Code
  - 자동화
  - Obsidian
  - 블로그
---

이 글은 집 Windows PC 한 대에서 Claude Code가 일하게 하고, 결과 확인과 승인은 밖에서 하는 구조를 만들며 2026년 12월 30일에 한 일의 기록입니다.

첫 프로젝트는 이 블로그입니다. 이 글의 초안 작성이 라우터로 보낸 첫 번째 실제 지시였습니다.

```text
지시함에 텍스트 파일 추가 → 라우터가 프로젝트 선택 → Claude Code 실행 → PR 생성 → 미리보기 확인 → 사람이 병합
```

## 역할 나누기 - 허브, 볼트, 프로젝트 저장소

세 가지를 서로 다른 폴더로 나눴습니다.

| 폴더 | 역할 |
| --- | --- |
| 허브 | 지시함과 라우터 |
| Obsidian 볼트 | 현황 노트 |
| 프로젝트 저장소 | 실제 작업 대상 |

볼트는 비공개 GitHub 저장소로 동기화합니다.

### 현황 노트

현황 노트는 세 구역으로 고정했습니다.

```markdown
## 답해 주실 것

## 진행 중

## 최근 완료
```

세션은 각자 자기 파일 하나만 씁니다. 전체를 모아 보는 `현황.md`는 각 파일을 끼워 보여 주기만 합니다. Obsidian에서는 내부 링크 앞에 느낌표를 붙이면 [다른 노트를 끼워 넣을 수 있습니다](https://obsidian.md/help/embeds).

```markdown
![[노트 이름]]
```

### 글 하나에 PR 하나

글 하나는 브랜치 하나, PR 하나로 다룹니다. PR을 열면 Netlify가 [Deploy Preview](https://docs.netlify.com/deploy/deploy-types/deploy-previews/)를 만들고, 이 미리보기를 본 뒤 사람이 병합합니다.

## 맡길 일과 승인할 일 - Claude Code 권한 규칙

작업은 세 단계로 나눴습니다.

| 작업 | 처리 |
| --- | --- |
| 작업 브랜치 안의 일 | 자동 허용 |
| `main` 푸시와 병합 | 승인 필요 |
| 강제 푸시 | 금지 |

Claude Code는 규칙을 [금지, 확인, 허용 순서로 검사](https://code.claude.com/docs/en/permissions#manage-permissions)하고, 먼저 일치한 규칙을 따릅니다.

다만 **명령에 대한 권한 규칙은 글자 모양만 비교하므로 완전한 차단 장치가 아닙니다.** 공식 문서도 명령 인자를 제한하려는 Bash 패턴은 [깨지기 쉽다고 설명합니다](https://code.claude.com/docs/en/permissions#read-only-commands).

설정한 규칙은 실제로 짧게 실행해 허용과 차단을 하나씩 확인했습니다.

### 허용 규칙과 폴더 신뢰

프로젝트의 `.claude/settings.json`에 적은 허용 규칙은 [폴더 신뢰를 승인해야 적용됩니다](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust). 확인 규칙과 금지 규칙은 승인 전에도 적용됩니다.

## 지시 전달하기 - 지시함과 라우터

`inbox` 폴더에 텍스트 파일을 넣으면 라우터가 읽습니다. 라우터는 Node.js로 만들었고 외부 패키지는 쓰지 않았습니다.

### 프로젝트 고르기

프로젝트는 아래 순서로 정합니다.

1. 지시에 들어 있는 키워드로 고릅니다.
2. 정해지지 않으면 Haiku 모델에 도구 없이 분류만 맡깁니다.
3. 그래도 정하지 못하면 실행하지 않고 현황 노트에 올립니다.

처음에는 키워드에 "글"과 "초안"도 넣었지만, "구글"이나 "메일 초안"도 걸릴 수 있어서 결국 뺐습니다.

### Claude Code 실행하기

프로젝트가 정해지면 해당 저장소 폴더에서 `claude -p`를 실행합니다. `-p`는 Claude Code를 [비대화형으로 실행하는 옵션](https://code.claude.com/docs/en/headless)입니다.

지시 원문은 명령줄이 아니라 표준 입력으로 넘깁니다. 실행 중에 승인이 필요한 일은 자동으로 거절됩니다.

### 멈추거나 꺼졌을 때

실행 시간이 60분을 넘으면 중단합니다. 실행 도중에 꺼져서 끝나지 못한 지시는 다시 실행하지 않습니다. 같은 지시로 PR이 두 번 생기는 것을 막기 위해서입니다.

## 오전 9시 전에는 빌드되지 않는 글 - Hugo의 시간대

작업 중에 Hugo의 날짜 처리 방식도 발견했습니다. 설정에 시간대가 없으면, 오늘 날짜로 쓴 글이 한국 시간 오전 9시 전에는 빌드에서 빠집니다.

Hugo는 시간대가 없는 날짜를 [`timeZone` 설정에 따라 읽고, 설정이 없으면 UTC를 사용합니다](https://gohugo.io/configuration/all/). `2026-12-30`이라고만 적으면 UTC 0시, 한국 시간으로는 오전 9시가 됩니다. 그 전까지는 미래의 글이고, Hugo는 기본적으로 [미래 날짜의 글을 빌드하지 않습니다](https://gohugo.io/getting-started/usage/).

## 아직 안 된 것

- Remote Control: 폰에서 Claude Code 세션에 직접 말하는 [Remote Control](https://code.claude.com/docs/en/remote-control)은 연결하지 못했습니다. 계정 설정을 바꾼 뒤에 할 예정입니다.
- 사용량 표시: 아직 만들지 않았습니다.

## 마무리

지금은 라우터로 보낸 첫 번째 실제 지시로 이 글의 초안을 쓴 단계입니다. 다음에는 계정 설정을 바꾸고 Remote Control을 연결하려 합니다.
