---
title: "Handing Work to Claude Code on My Home PC: Building a Remote Work Hub"
date: 2026-12-30
draft: false
translationKey: "remote-work-hub"
description: "Building a setup where Claude Code works on my home Windows PC while I check results and approve from elsewhere."
tags:
  - Claude Code
  - Automation
  - Obsidian
  - Blog
---

This is a record of building a setup where Claude Code works on a single Windows PC at home, while I check the results and approve them from elsewhere.

- **Why**: to remotely hand off personal projects and other things I'm interested in
- **First project**: this blog
- **First real instruction sent through the router**: drafting this post

```text
Add a Markdown file to the inbox
  → the router picks a project
  → Claude Code runs
  → a PR is created
  → check the preview
  → a person merges
```

## Separating Roles — Hub, Vault, and Project Repositories

I split everything into three folders to keep the roles from mixing.

| Folder | Role | Notes |
| --- | --- | --- |
| Hub | Inbox and router | Holds the project list |
| Obsidian vault | Status notes | Holds only notes for people to read, synced through a private GitHub repository |
| Project repository | Where the actual work happens | One per project |

Adding a project means adding:

- A project repository
- An entry in the hub's project list
- An entry in the vault's status note
- Permission rules and folder trust (explained below)

### Status Notes

Three fixed sections.

- **Needs your answer**: things that need a person's decision
- **In progress**: what is being worked on now
- **Recently done**: what is finished

I kept multiple sessions from editing the same file, and `현황.md` (“status” in Korean) only embeds each project's file.

In Obsidian, adding an exclamation mark before an internal link [embeds another note](https://obsidian.md/help/embeds).

```markdown
![[note name]]
```

### One PR per Post

- Each post gets one branch and one PR.
- Opening a PR makes Netlify create a [Deploy Preview](https://docs.netlify.com/deploy/deploy-types/deploy-previews/).
- A person merges it after checking the preview.

{{< accordion mode="open" >}}
{{< accordionItem title="What to Delegate and What to Approve — Claude Code Permission Rules" >}}

| Action | Handling |
| --- | --- |
| Work inside a working branch | Allowed automatically |
| Pushing to or merging into `main` | Needs approval |
| Force push | Denied |

- **Evaluation order**: [deny → ask → allow](https://code.claude.com/docs/en/permissions#manage-permissions). The first matching rule applies.
- **Testing**: I ran 7 cases non-interactively. Work such as builds was allowed, while force pushes and pushes to `main` were blocked.

**The rules only compare the text of a command, so they are not a complete barrier.** The official documentation also describes Bash patterns that try to constrain command arguments as [fragile](https://code.claude.com/docs/en/permissions#read-only-commands).

### Allow Rules and Folder Trust

Rules in a project's `.claude/settings.json` take effect at different times depending on their type.

| Rule | When it applies |
| --- | --- |
| Allow | [After the folder is trusted](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust) |
| Ask, deny | Even before the folder is trusted |

Running `claude -p`, as the router described below does, never shows the trust prompt. The folder therefore has to be trusted before any work is handed to it.

## Delivering Instructions — Inbox and Router

- **Inbox**: the `inbox` folder. The router reads any Markdown file (`.md`) placed there.
- **Router**: built with Node.js, without external packages.

### Choosing a Project

1. Match keywords in the instruction.
2. If that does not settle it, have the Haiku model do the classification only, with no tools.
3. If it still cannot be decided, do not run it. Post it to the status note instead.

At first, the keywords included the Korean words for “post” (글) and “draft” (초안). I ended up removing them because they could also match “Google” (구글) or “email draft” (메일 초안).

### Running Claude Code

- **Execution**: the router runs `claude -p` in the project's repository folder. `-p` is the option for [running non-interactively](https://code.claude.com/docs/en/headless).
- **Passing the instruction**: it goes through standard input, not the command line. This keeps the text of the instruction from becoming part of the command, so it is passed only as input data.
- **Actions that need approval**: they are denied automatically because nobody is there to ask. The router's work ends at creating a PR.

### When It Stalls or Shuts Down

- **Over 60 minutes**: the run is stopped.
- **Shut down mid-run**: the instruction is not run again, because the same instruction could create two PRs.

{{< /accordionItem >}}
{{< /accordion >}}

## Not Done Yet

- **Sending instructions from elsewhere**: for now, I put files directly into the `inbox` folder on the PC. I plan to add a way to do this from my phone later.
- **[Remote Control](https://code.claude.com/docs/en/remote-control)**: this lets me talk to a Claude Code session directly from my phone. It is not connected yet. I plan to do that after changing my account settings.
- **Usage display**: not built yet.

## Closing Thoughts

Building this together with Claude made it easy. Next, I want to connect Remote Control so I can give instructions straight from my phone.
