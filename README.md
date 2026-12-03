# Meeting Sketch

A whiteboard for the moment someone asks, **“Wait, what do you mean by that?”**

Say one messy thing. Get one small diagram. Correct it together while everyone is still in the room. Runs inside your existing ChatGPT or Claude conversation. No API key, bot, or recording.

## Try it in one minute

1. Open [the sketch prompt](skills/sketch-this/SKILL.md) and use GitHub’s **Copy raw file** button.
2. Paste it into a new [ChatGPT](https://chatgpt.com/) or [Claude](https://claude.ai/new) chat. Send it once per meeting.
3. Type or dictate a sentence from the discussion. If product terms matter, add a line defining them. Share the resulting card, not your whole chat.

**Try saying:** “If you invite someone who’s already in another workspace, they should just be able to switch over.”

**Example card**

> **My read:** An existing user should be able to move into the workspace they were invited to.
>
> **Sketch:** `Open invite → [accept membership?] → switch workspace`
>
> **Check:** Does opening the link grant membership, or do they still need to accept?

**Now correct it:** “They still have to accept. What I meant was they shouldn’t need to sign in again.”

> **My read:** A signed-in user accepts the invite without signing in again.
>
> **Sketch:** `Signed in → open invite → accept → enter invited workspace`

Copy the corrected card into your spec. That’s the whole loop.

## Prefer a reusable command?

Clone the repo, then copy `skills/sketch-this` to the personal skills directory for your client (macOS/Linux):

```sh
git clone https://github.com/gvkhosla/meeting-sketch.git
# Claude Code
mkdir -p ~/.claude/skills && cp -R meeting-sketch/skills/sketch-this ~/.claude/skills/
# Or Codex CLI
mkdir -p ~/.agents/skills && cp -R meeting-sketch/skills/sketch-this ~/.agents/skills/
```

Start a new client session signed in with your eligible subscription. In Claude Code type `/sketch-this`, or in Codex type `$sketch-this`, followed by your meeting fragment. Reply normally to correct the sketch. Your provider’s plan limits apply.

## Scope and privacy

This MVP is a conversational skill, not a transcription app. It sees only what you give it in the chat. The service you use receives that text under its own data settings; use approved tools and get permission before sharing meeting content. Use a fresh chat for each meeting.

## Build it with me

Inspired by Michael Lailey’s idea of rewording and visualizing technical product discussions **during** the meeting. The first experiment: can a tiny sketch reveal that two people meant different things by the same word?

Pull requests welcome. The most useful contribution is a [new issue](https://github.com/gvkhosla/meeting-sketch/issues/new) with a fictional or anonymized exchange: what was said, what got drawn, and what the room corrected. Please leave real customer and meeting details out. Let’s find out what deserves a button before we build a meeting app around it.

[MIT licensed](LICENSE).
