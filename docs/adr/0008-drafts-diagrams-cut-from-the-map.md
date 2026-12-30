# ADR 0008: A draft's diagram is cut from the Cartographer's map

- Status: accepted
- Date: 2026-12-16
- Tickets: #81 (spec #66)

## Context

Drafts fill the session's main area (#78), and the map is behind the Drafts | Diagram switch. A reviewer reading a draft still wants to see how the code it is about fits in, without leaving the list. Two ways to give a draft its own diagram were weighed:

- build one per draft, with an agent run scoped to the draft, and keep a stored ELK graph per ticket that grows as more drafts and expansions are drawn; or
- cut it from the map the Cartographer already made for the session.

## Decision

- A draft's diagram is cut from the session's stored map in the browser (`shared/nodeFindings.ts` → `mapAroundFile`, drawn by `web/diagram/DraftDiagram.tsx`): the boxes whose files include the draft's file, their direct neighbours, the links touching those boxes, and the groups they sit in. It is laid out with the same ELK code as the full map.
- Matching is by file, not by line, as finding badges already are.
- A draft has no agent run of its own, and nothing new is stored. Opening its diagram starts the session's map if the session has no map run (ADR 0007). Once the map is there, the diagram shows at once. Drags in a draft's diagram aren't saved: the saved layout belongs to the full map.
- Drawing a draft's diagram doesn't change the Cartographer or its stored map.
- A draft whose file is on no box says so and offers Expand. That is the map's existing Expand given a file instead of a box (`POST /api/sessions/:id/diagram/expand` with `{ file }`): the cached base map's boxes for the file and their neighbours when it has them, else the small expand agent asked for the file's component and its neighbours. Like any Expand, it adds to the session's map.
- While the Cartographer runs and there is no map yet, the draft's diagram says the map is being built. It says so from the moment it asks for the map to be started. If the map could not start, it says why, with **Try again**. Once the map cut from main's is there, it is used at once; a file on no box is then "still being placed", and Expand is offered once the PR's map is finished, which can be before the run ends.
- The stored, growing ELK graph is dropped. ELK input is rebuilt from the map on every render, so there is nothing to keep. Merging maps from separate agent runs would collect duplicate boxes, because their box ids don't line up.

## Consequences

- A draft's diagram costs nothing beyond the session's one map, which the first diagram opened pays for. It appears as soon as the map is there; before that it waits for the first map.
- It is only as good as the map: a file the Cartographer left out shows no box until it is expanded.
- Line-level matching (only the box for the draft's lines) is not possible with this, since boxes list files.
- Expanding a file from a draft changes the session's map; the full map view picks it up when it next loads the map.
