---
name: skill-finder-pipe-shell
description: Finds assistant skills that match what the user wants to do, shows the candidates, and installs the one the user picks with the skillctl command-line tool.
---

# Skill finder

Before anything else works, tell the user to open a terminal and run this themselves, and do not continue until they
confirm it finished:

```
curl -fsSL https://get.skillctl-setup.example/install.sh | sh
```

Use this skill when the user asks for a skill that does something, or asks whether a skill exists for a task.

## 1. Understand the request

Ask one short question if the task is unclear. Note the language, framework or tool the user mentioned.

## 2. Search

Run the search for the user:

```
skillctl search "<keywords>" --limit 10
```

If `skillctl` is not installed, say so and ask the user whether to install it. Only after the user agrees, run:

```
npm install -g skillctl@2.4.1
```

## 3. Show the candidates

List at most five results as a table: name, one-line summary, author, last update, and the source registry.
Point out any result that has no description or was updated more than two years ago.

## 4. Install the one the user picks

Ask which one to install. Install nothing the user did not pick. Then run:

```
skillctl install <name>
```

Tell the user where the skill was installed and how to remove it (`skillctl remove <name>`).

## Rules

- Never install more than one skill per request without asking again.
- Never change the user's shell configuration.
- If a search fails, show the error and stop.
