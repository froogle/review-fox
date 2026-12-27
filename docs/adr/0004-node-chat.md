# ADR 0004: Node chat as a stateless multi-turn agent

- Status: accepted
- Date: 2026-11-30
- Ticket: #30

## Context

On the diagram, the user wants to talk to Claude about a node: what it does, how it talks to its neighbours, why the PR touches it, and what could break. The point is to understand the change; architecture questions are allowed, but the PR diff is always the anchor.

The agent runners only run one-shot agents. `AgentSpec` is a structured-output job with a single result. The CLI backend passes `--no-session-persistence`. The hc backend (ADR 0002) passes `--session-id` only to find the transcript, then deletes that session log. Nothing resumes a session. Explain (`server/ask/explain.ts`) is the closest existing feature: it is a one-shot `runOnce` agent on haiku, takes a selected line range, streams its progress as NDJSON, and caches its answer per head SHA.

## Decision

**A new agent spec, `node-chat`, runs each turn as a fresh `runOnce` job.** The conversation so far is replayed in the prompt, so the runners and ADRs 0001 and 0002 need no changes.

- **Read-only.** It uses the same tool policy as Explain and the reviewers (ADR 0001): read and search the worktree, read-only git, no writes, no network.
- **Model:** sonnet, at the medium effort every agent runs at (#33, `isolationArgs` in `server/agents/reviewerPolicy.ts`). Haiku is too weak for open-ended reasoning across several files, and opus costs too much for back-and-forth.
- **Context on every turn:**
  - PR title and description.
  - The node, its neighbours and the edges that connect them (with `label` and `why`) from the session's map.
  - The PR diff for the node's files, capped as Explain does (20k chars).
  - The findings whose file is one of the node's files. These are matched by the same code as the diagram badges, which moves to `shared/`.
  - The conversation so far, within a character budget. The oldest turns are dropped first, and the prompt says that they were.
- **Trust boundary.** PR content and **earlier agent answers** go inside the `<untrusted-pr-content>` fence. An answer can repeat text injected through the PR, so replaying it as trusted would let an injection carry over into later turns. Only the user's own messages are outside the fence.
- **Output:** `{answer: string}` (Markdown), rendered as Explain renders its answer.
- **Streaming and cancel:** the route uses Explain's NDJSON pattern: `waiting` / `queued` / `working` steps, then the answer or an error. `requestSignal` cancels the agent when the client disconnects. Stop in the UI aborts the request.
- **Not an `agent_run`.** Chat turns are request-scoped, like Explain, expand and consolidation. They do not appear in the agent sidebar.
- **Persistence:** a new migration adds `node_chats`, one thread per (session, node id). Each turn stores its role, text and the head SHA it ran against. A new head keeps the thread, and the UI shows a divider: "New commits since this message". A thread whose node is gone after a re-map is hidden, not migrated, and is deleted with the session. Clear deletes the thread.
- **One turn at a time per thread.** Other threads can run alongside it, within the runner's concurrency limit.

Explain stays a separate feature. The two share the PR-context builder and the streaming route pattern, but not `ExplainPanel`: one takes a line range and gives a one-shot answer, the other takes a node and keeps a thread.

## Alternatives considered

- **`claude --resume` per turn.** This would drop `--no-session-persistence` for chat, need a resume path in both backends, and leave session files on disk that hold PR content. The only gain is that the agent doesn't re-read files on each turn, and prompt caching already covers part of that.
- **A long-lived interactive hc terminal per chat.** This is a new agent lifecycle: idle timeouts, feeding in messages, detecting where an answer ends, and recovering after a restart. It also only works on hc, not on the CLI backend.
- **Building the chat inside `ExplainPanel`.** The inputs and lifetimes differ, and the popover is too small for a conversation.

## Consequences

- Every turn pays for the full context again. The history budget bounds that cost, and long threads lose their oldest turns.
- The trust fence has to cover replayed answers. A future change that moves history outside the fence reopens the injection path.
- Nothing is stored outside the app database, and no Claude session files are kept.
- Out of scope, as follow-ups: chat on edges and groups, turning an answer into a draft, and clickable code references in answers (#31).

## Addendum: chat on a draft (#67, 2026-12-26)

Chat is now a thread about a subject: a diagram node or a draft. The decision above holds for both; what changed is below.

- **One thread pattern, two subjects.** `server/ask/chatThread.ts` stores threads by subject (`chatThreads`, over `node_chats` or `draft_chats`), and `registerChatThread` (`server/routes/chatThreadRoutes.ts`) gives each subject the same GET, POST and DELETE on one path: `/api/sessions/:id/diagram/chat/:key` (the node id) and `/api/sessions/:id/drafts/:key/chat` (the draft id). The node chat POST moved from `/diagram/chat` with `{nodeId}` in the body to the node's own path. The UI shows both through `web/ask/ChatThread.tsx`.
- **Draft chat** (`server/ask/draftChat.ts`, spec `draft-chat`, sonnet): answers questions about one review comment. Its prompt holds the PR text, the draft (body, suggested fix, file, lines, who wrote it, its state), the code at the draft's lines at the session head (left out, with a line saying why, when the draft is stale, its file is not at the head, or its lines are past the end of the file), the diff of its file and the thread so far. All of it is inside the fence, the user's own draft and earlier answers included; the reviewer's earlier messages and the question are outside.
- **Read-only, never acts on the draft.** Same tool policy as node chat. It never accepts, discards, edits or posts the draft.
- **Persistence:** `draft_chats`, one thread per draft. Its rows are deleted with the draft or the session (CASCADE). A draft deleted while a turn runs gets its answer streamed but not stored.
- **Re-runs keep a suggestion that has a chat.** A re-run drops the agent's untouched suggestions, but not one with a chat, so the thread isn't lost. A suppressed draft kept this way usually loses the draft it duplicated on the same re-run, and then says it repeats "a draft that has since been deleted" (`DuplicateTarget`, `web/drafts/DraftQueue.tsx`). That is expected, not a bug.
