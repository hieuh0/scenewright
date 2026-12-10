---
title: "Pipelined Flow generation: up to four renders in flight"
date: 2026-12-08
summary: "Hand-off submits plus collect passes keep up to 4 Flow image/video jobs rendering; review found and fixed result misattribution, credit undercount and reconcile starvation"
---

# Pipelined Flow generation: up to four renders in flight

## What happened
Implemented phases 1-4 of plans/261207-0305-flow-pipelined-generation.
- Shared contract: `max_in_flight` (1-4, default 4), `handoff` on click specs, `jobs.collect` / `collect.done`, `collect_id` on link upkeep and collect-pass job messages, `in_flight` in `GET /queue`.
- Server: `queue/in-flight.ts` plus coordinator changes. Hand-off jobs leave the tab after Flow accepts the submit; collect passes every 15 s match results by prompt; orphans from a disconnect are adopted and collected, never resubmitted.
- Extension: `collect-driver.ts`, hand-off stop in `click-driver.ts`, work-tracker and runtime ids for collect passes, `pendingResultIds()` / `tileFailureText()` in FlowPage.
- Dashboard lists rendering jobs with percent; skills and the API reference no longer claim "one unit at a time"; constraint 7 of the port plan updated.

## Review findings fixed
An independent review found five real defects, all fixed with regression tests:
- A late result of a cancelled or timed-out job could be taken by a new job with the same or a contained prompt (the extension matches prompts by containment). Retired prompts now block overlapping prompts for 15 minutes, and overlap, not equality, is the conflict rule.
- Adopted jobs counted 0 credits after a reconnect. The approved cost is now stored in `extra.approved_cost`, with the worst case as fallback.
- Exclusive reconciles could starve under a steady pipelined queue. New submits now stop while such a reconcile waits.
- A pass that errored or ran out of budget still failed overdue jobs. TIMEOUT now needs a `complete` pass, or 10 minutes past the deadline.
- Messages from a stale collect run were accepted. They are now checked by `collect_id`.

## Decision
Old tests run with `max_in_flight: 1` (the old behaviour). The pipelined behaviour is covered in `apps/server/test/queue-pipelined.test.ts` and `apps/extension/test/collect-driver.test.ts`.

## Next steps
- Phase 5 live run on Flow ("Title Check" project, about 140 credits) needs the user's go-ahead.
- Open items: per-job percent during collect passes is always null; video tile keys (`title#index`) may shift if Flow repeats titles.
- Tests: shared 33, dashboard 18, extension 188, server 322; typecheck, lint and extension build pass.

> Historical work record — not durable authority. Prefer docs/specs/ADRs for current decisions.
