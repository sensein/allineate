# Annotation merge: per-annotator layers, consensus, concurrent edits, review, merged export (design, issue #25)

Status: proposed (design for issue #25, `needs-design`), first written 2026-12-16, updated 2026-12-19 after the second
review. The decisions in section 11 are open. No product code is in this PR.

It builds on:

- label schema and QA protocol (#10): `docs/labels/SCHEMA.md`, `docs/labels/QA.md`,
  `docs/labels/DECISION-pseudo-labels.md`, `src/allineate/labels.py`
- freehand tracing (#42): `packages/annotate/src/trace.ts`, `packages/app/site/trace-ui.js`, `trace` in `packages/app/site/py/ng_prelude.py`
- project file (#22): PR #59. It is a ZIP with `project.json` and one or more label documents under `labels/<name>/`.
- peer-to-peer data model (#24): `docs/design/P2P-COLLAB.md`, PR #56; its first phase (signed author logs and sync in
  `packages/collab`) is PR #62
- UI modes (#19, merged in PR #54): `docs/design/UI-MODES.md`, whose Review mode writes the review records of 7.3
- evaluation harness (#16, merged in PR #46): `src/allineate/evaluate`, `docs/models/EVALUATION.md`
- security review (#26, merged in PR #44): `docs/security/REVIEW.md` ("Annotation merge (#25)") and
  `docs/security/findings.md`

**Summary.** Per-annotator layers are always kept, unchanged, with their signatures. A consensus is computed from them
as a **candidate**; it becomes gold only when a reviewer from the gold-set manifest accepts it with a signed decision.
Semantic consensus is a voxel vote. Unlabeled voxels abstain, any `ignore` vetoes (default), there is a quorum, and ties
go to review. Object consensus matches objects across annotators: by mask IoU (default 0.5), point distance or polyline
coverage, one object per annotator per cluster. Inside a person's own layer there are no concurrent edits (#24: one writer
per log). Shared review layers use **last-writer-wins on whole objects, with full history and conflicts flagged for
review**, and painted voxels replay strokes in one total order. Vertex-level CRDTs do not merge geometry meaningfully,
so they are not used. The merged export is one label document per view, with label sets `<task>__<author>`,
`<task>__candidate` and the accepted `<task>`. The signed logs and review decisions go next to it in the project file. A
Python verifier checks the export end to end before anything enters the gold set.

## 1. What exists today and what this design adds

| Exists | Where | Used here for |
|---|---|---|
| Provenance per label: `source` (`human`, `consensus`, `pseudo`, `program`), `annotator`, `confidence`, `params`, `derived_from` | `SCHEMA.md` "Provenance"; `labels.Provenance` | attribution of each author's voxels and of consensus voxels |
| Semantic sets with a voxel-wise `prov` array; instance sets with an instance table | `labels.LabelSet` | per-author sets keep their author's provenance voxel by voxel |
| `unknown` (254) and `ignore` (255), excluded from loss and metrics; erase outlines (`mode: subtract`) that are not labels | `SCHEMA.md` "Ignore regions", "Erase outlines" | vote rules (3.2) |
| Versions with content hash and parent chain; `diff` | `labels.commit`, `verify_version`, `diff` | gold versions; review diffs |
| Pairwise agreement: `semantic_agreement` (Dice, kappa, observed agreement on voxels both labeled); `instance_agreement` (greedy one-to-one, IoU >= 0.5) | `labels.py` | agreement metrics (5), reused |
| Gold protocol: two blind annotators, a third person adjudicates into a `consensus` record with `derived_from`, both raw annotations kept | `QA.md` | review flow (7), gold entry (9) |
| `evaluation_labels(..., strict=True)` refuses weak sources | `labels.py`; harness `truth_from_documents` | gold entry (9) |
| Tracing: semantic tasks only (`tissue`, `regions`, `layers`). Strokes are outline + filled mask in a `TraceStore`, replayed in order. Export uses provenance `source=human`, `tool=allineate.trace`, `annotator` (default `anonymous`). | `trace.ts`, `trace-ui.js`, `ng_prelude.py` `trace.document` | what an author layer holds |
| Author logs: signed, append-only, one writer per log, outlines rather than voxels; per-author `TraceStore` at each receiver | #24 design, section 4.4 | the input of every merge |

What is missing, and added here: rules that combine N annotators into a consensus; object matching for consensus (as
opposed to pairwise agreement); N-annotator agreement statistics for the harness; a policy for concurrent edits of shared
objects; a review and accept flow with authority; the merged export; and the path into the gold set.

## 2. Layers: per-annotator layers are always kept

- **Author layer** = everything one person drew for one view, from all their logs (#24: one log per tab or device,
  grouped by `userId`). It is read-only for everyone else. A merge never edits it.
- **Candidate layer** = the output of the consensus rules (sections 3 and 4) over a chosen set of author layers. It is
  recomputed whenever an input changes. It is never truth by itself.
- **Review layer** = the reviewer's decisions and corrections on top of the candidate. Several reviewers may share it
  (section 6).
- **Accepted layer** = candidate plus review, frozen by a signed acceptance (section 7). Only accepted layers can enter
  the gold set.

In the viewer (Review mode, #19), each layer is a toggle. Author layers have their author's color; the candidate shows
agreement as opacity and conflicts hatched.

Inputs to a merge are pinned by **heads**: for each log, the last `seq` and its hash. A candidate, a review decision and
an acceptance all name the heads they saw, so the result is reproducible and later edits do not change it silently.

## 3. Consensus for semantic labels: voxel vote

### 3.1 Common grid

Each author's labels live on the trace grid of their log (`grid.set` in #24: asset, level, offset, shape). Different
assets cannot be merged. Different levels are merged on the **finest** level among the inputs. Coarser labels are
upsampled by nearest neighbor (each fine voxel takes the coarse voxel that contains it, in physical micrometers). The
size of a coarser level is rounded up to whole voxels, which does not make the merged grid larger (issue #453), and
the level of each input is recorded in the provenance `params`. Gold tasks fix the grid to the bank view (section 9),
so this case arises only for ad hoc rooms.

### 3.2 Per-voxel rule

Each author `i` gives each voxel a value `v_i`: 0 (unlabeled), a class of the task, `unknown` (254) or `ignore` (255).
The default rule, with each parameter recorded in the candidate's provenance `params`:

1. **Abstain**: `v_i = 0` is no vote. Erasing (a `subtract` outline) leaves 0, so an erase is an abstention, never a
   vote for `background`. Only voxels painted `background` (1) vote background (`SCHEMA.md`, "Erase outlines").
2. **Ignore veto** (`ignore_policy = "veto"`): if any author marked the voxel `ignore`, the candidate is `ignore`.
   `ignore` means "this region is unusable" (artifact, seam, fold), and one person seeing an artifact is enough to keep
   it out of truth. The alternative, `"vote"`, counts `ignore` as a class like any other.
3. **Quorum**: with fewer than `min_votes` non-abstaining authors, the candidate is 0 (not labeled), and the voxel counts
   as single-annotator coverage. Default `min_votes = 2`.
4. **Majority**: if a value (a class, or `unknown`) has more than `threshold` of the non-abstaining votes, it wins.
   Default `threshold = 0.5` (strict majority).
5. **Tie or no majority**: the candidate is 0 and the voxel goes into the **conflict mask**. A person decides (section 7);
   there is no automatic tie-break by seniority, confidence or time.

Outputs: candidate class array (uint8), vote-count array (votes for the winner, and total votes), conflict mask, and
per-class statistics. Confidence weights (`Provenance.confidence`) are **off** by default. Self-rated confidence is not
calibrated across people, and weighting it would let one confident annotator outvote two. A `weights` option exists for
experiments and is recorded when used. STAPLE (expectation-maximization estimates of each rater's sensitivity and
specificity) may be reported as a diagnostic. It is not used to make labels, because QA.md treats agreement as
consistency, not validation.

Worked examples (3 annotators, `min_votes = 2`, `threshold = 0.5`):

| Votes (A, B, C) | Candidate | Why |
|---|---|---|
| cortex, cortex, 0 | cortex | 2 of 2 votes |
| cortex, white_matter, 0 | conflict | 1:1 tie |
| cortex, white_matter, cortex | cortex | 2 of 3 |
| cortex, ignore, cortex | ignore | veto |
| cortex, 0, 0 | 0, single coverage | quorum not met |
| unknown, unknown, cortex | unknown | 2 of 3; stays excluded from loss and metrics, counted in QA |
| layer_2, layer_3, layer_4 | conflict | no majority |

With two annotators (the gold protocol), majority means both agree. The candidate is then exactly the agreement, and
every disagreement goes to the third person, as `QA.md` asks.

### 3.3 Hierarchy

Classes have ancestors (`labels.ancestors("layer_3") == ["cortex", "tissue"]`). A conflict inside a fine task can still
be an agreement in a coarser one: `layer_2` against `layer_3` is `cortex` either way. The candidate of the fine task
stays a conflict, but the merge also derives candidates for the coarser tasks that the inputs imply. `layers` gives
`regions`, which gives `tissue`. This follows the schema's rule that fine labels imply coarse ones and never the reverse.
The derived sets carry `params.derived_task_from = "layers"`.

## 4. Consensus for objects: matching

Objects are instances (`cells`: `nucleus_soma`; `vessels`: `vessel_segment`) and vector annotations (points, polygons,
boxes, polylines). Tracing does not make instances yet. MicroDraw (#20), the drawing tools (#21) and point tools will.
The rules are set now so that those tools record what merging needs.

### 4.1 Coverage: where an annotator looked

With sparse annotation, an object that A drew and B did not is either a miss by B or a region B never looked at. Only
the first case is a disagreement. So each author's **coverage** is needed:

- semantic and instance label sets: the voxels the author labeled, including `background`, `unknown` and `ignore`
  (instance sets store those as instances of those classes, `SCHEMA.md`);
- points and polylines: an explicit region. This design adds a convention: a `box` or `polygon` annotation of class
  `background` with `properties.complete = true` means "every object of this task inside is annotated". It is a
  documentation change to `SCHEMA.md` (minor version 1.1.0), and validation does not change.

Matching compares objects only inside the intersection of the authors' coverage. Objects outside it remain in the author
layers, are counted as single-annotator, and do not enter the candidate.

### 4.2 Similarity and matching

| Geometry | Similarity | Default threshold | Sweep reported |
|---|---|---|---|
| masks (instance voxels, filled polygons) | IoU of voxel sets | 0.5 | 0.5-0.9 in steps of 0.1 (as QA.md) |
| boxes | IoU of boxes | 0.5 | 0.5-0.9 |
| points (cell centers) | distance in micrometers | 0.5 x the class's typical diameter at the grid's resolution (nucleus: 5 um, recorded) | 0.25-1.0 x diameter |
| polylines (vessel centerlines) | symmetric coverage: the fraction of each line within `d` of the other, averaged | 0.5, with `d` = max(2 voxels, the annotated radius) | 0.3-0.9 |

Two annotators: one-to-one **maximum-weight matching** over pairs at or above the threshold (Hungarian algorithm,
`scipy.optimize.linear_sum_assignment`; scipy is already a dependency). `labels.instance_agreement` matches greedily in
IoU order. For agreement numbers, greedy and optimal matching differ only in ambiguous cases. A consensus should not
depend on the order, so it uses the optimum; agreement reports keep the greedy number for comparison with earlier
reports.

N annotators: **clusters**. Sort all cross-author pairs at or above the threshold by similarity, best first. Join two
clusters unless that would put two objects of the same author in one cluster. A cluster with at least `min_votes`
authors (default: a strict majority of the authors whose coverage includes it) enters the candidate:

- mask: the voxels inside more than half of the members' masks (a majority mask); points: the mean position;
  boxes: the median of each coordinate; polylines: no automatic geometry, the reviewer picks one member;
- class: the majority class of the members; on a tie, the cluster goes to review;
- clusters below the quorum, and objects unmatched inside shared coverage, go to review as possible misses or false
  positives.

The candidate's instance table points each consensus instance to a consensus provenance record whose `derived_from`
lists the members' provenance ids. Its `params` hold the cluster's member ids (author log, object id) and their
similarities.

## 5. Inter-annotator agreement for the evaluation harness (#16)

`docs/models/EVALUATION.md` lists "inter-annotator agreement shown next to model numbers" as not done. The merge
produces those numbers from the **raw author layers**, never from the candidate or accepted layer: adjudication would
inflate agreement.

- **Semantic**, on voxels where both or all annotators voted (unknown and ignore excluded, their frequencies
  reported):
  - pairwise: `semantic_agreement` as it is (per-class Dice, prevalence per annotator, observed agreement, Cohen's
    kappa, macro-Dice, confusion matrix);
  - N annotators: **Krippendorff's alpha** (nominal). It handles missing votes, which sparse annotation always has.
    Fleiss' kappa assumes the same number of raters per item and is not used.
- **Objects**: pairwise precision, recall and F1 after matching, at each threshold of the sweep (4.2); mean IoU or mean
  distance of matches; counts per unit area for each annotator; for N annotators, the mean of the pairwise values and
  the cluster size histogram.
- **Boundaries** (layers, cortex and white matter): mean and 95th-percentile distance between annotators' class
  boundaries in micrometers (QA.md).
- **Model next to people**: for each model, accuracy against the accepted labels, and also against each annotator
  separately. The table then shows "model vs A", "model vs B" and "A vs B", the human ceiling QA.md asks for.
- **Uncertainty and strata**: as the harness does everywhere: per class and per stratum (stain x level band x
  tissue), prevalence shown, cluster bootstrap over views and donors, and a flag below 30 positives. Every number is
  labeled `"kind": "consistency"`, like `semantic_agreement`.

Interface: a new module `allineate.evaluate.agreement` reads merged project files (or label documents with `__<author>`
sets) and returns a JSON section that `report.py` renders next to the accuracy section. Inputs are named by gold-set
version and document hashes, like the accuracy truth (`truth_from_documents` records `doc_id` and `content_hash`).

## 6. Concurrent edits of the same object: CRDT or last-writer-wins with history

### 6.1 Where concurrency can happen

- **Inside a person's own layer**: no concurrency. One writer per log (#24); two tabs of one person write two logs.
- **Across one person's logs** (two tabs or two devices editing the same object): rare, possible.
- **The shared review layer**: two reviewers adjudicating the same view at the same time. This is the real case.
- **Suggestions**: B proposes a change to A's object. It is an op in B's own log (`suggest`) that names A's object. It is
  never applied to A's layer. A, or a reviewer, adopts it.

### 6.2 Options, made concrete

**Outlines** (a polygon on one plane, the unit that tracing stores):

- A sequence CRDT over vertices (for example a Yjs `Y.Array` of points) would merge two concurrent reshapes of one
  outline by interleaving their vertices. The result is a polygon that neither person drew, often self-intersecting.
  Geometry has no meaningful merge at the vertex level.
- **Last-writer-wins on the whole object with history** keeps both versions. The later one (by hybrid logical clock,
  ties broken by the author's key) is shown, and the other is listed as a conflicting version for the reviewer. Nothing
  is lost, and what is shown is something a person drew. The author sets the clock, so receivers bound it (6.3).

**Painted voxels** (the result of replaying strokes, `renderBox` in `trace.ts`):

- A per-voxel last-writer-wins register (a CRDT) converges, but two reviewers painting overlapping regions with
  different classes at once would get a voxel-by-voxel mixture decided by clocks.
- **Stroke set with one total order**: the layer is the set of strokes from all writers. Every replica sorts them by
  (HLC, author key, seq) and replays them. Undo is a tombstone. Two replicas with the same strokes render the same voxels.
  This is a CRDT (a grow-only set plus a deterministic order), and it matches how `TraceStore` already works: an ordered
  list of edits, replayed per chunk. It does not hide conflicts: where concurrent strokes of different classes overlap,
  that overlap goes into the conflict mask.

### 6.3 Decision

Last-writer-wins on whole objects for outlines, points, boxes and polylines, and a totally ordered stroke set for painted
voxels. Both keep full history (signed ops are never deleted). **Concurrent changes are detected and flagged, not only
resolved.** Each op in a shared layer carries `deps`, the heads of all logs its author had seen. Two ops are concurrent
when neither depends on the other. Concurrent ops that touch the same object, or overlapping voxels with different
classes, appear in the review queue with both versions. A concurrent delete and update resolve to the update
(add-wins, as in an observed-remove set), so no one's work disappears without a review entry.

**Clocks are bounded.** The hybrid logical clock in each op is set by its author, so a reviewer with a far-future clock
would always win. Receivers therefore do not apply an op whose clock is more than 60 s ahead of their own (the bound
Trystero uses for its user state; #24's `Hlc.observe` ignores such values already). The op waits until the receiver's
clock catches up, which an honest skew of a few seconds does, so replicas still converge; a far-future op is never
applied, and its author is flagged in the roster and the review queue. A clock up to 60 s fast still wins ties within
that minute, but only for what is shown first: concurrent changes are flagged for review whatever their clocks say.

Not chosen: Yjs or another general CRDT library for this. Our ops must be signed one by one and attributed (security
review, #25 text). Yjs updates are opaque binary diffs that merge with each other, so per-op signatures would not
survive. The structures above need about a hundred lines on top of the #24 logs.

## 7. Review and accept flow, and who may accept

### 7.1 Roles and authority

| Role | May | Authority comes from |
|---|---|---|
| annotator | draw in their own layer, submit it, suggest changes to others | holding a key; in gold mode, being assigned the view |
| reviewer | decide conflicts, correct in the review layer, accept or send back | their key fingerprint in the **reviewers list of the gold-set manifest** (committed to git, so repository review controls it) |
| annotation lead | edit the manifest (assign views, list reviewers, record guideline versions) | proposed: changes to the manifest through reviewed pull requests (who maintains the reviewers list is open question 2, for the maintainer) |

In a room, the host can mark someone as reviewer (#24 `roles()`) to unlock the Review UI. For the gold set, only an
acceptance signed by a key in the manifest counts. A room role is a convenience, not an authority. **For gold views, a
reviewer may not accept a view whose author layers include their own** (QA.md: a third person adjudicates). For
training views, self-review is allowed and recorded (`params.self_review = true`).

**Local review and benchmark eligibility are two different checks.** An accepted set is truth for local review and
for training as soon as someone accepts it, self-review included (`evaluation_labels(..., strict=True)` reads it). It
enters the gold set only through the gold gate of 9.7, which checks the reviewer, the signature and the manifest.
Every check of the gate has a test that fails without it.

### 7.2 States and steps

Per view and task: `annotating` -> `submitted` (every assigned annotator has submitted) -> `in review` -> `accepted`, or
`sent back` (to one or more annotators, with a note) -> ... Per conflict item (a conflict region or object cluster):
`open` -> `decided` (choice recorded) or `deferred`.

1. **Blind annotation** (gold mode, #24 R10): annotators do not see each other's layers or the candidate. Their ops are
   withheld, not only hidden (#24 4.4): no peer sends ops of its logs until the blind phase ends, because a received but
   hidden layer can be read in the browser's developer tools. Each ends with a signed `submit` op naming the view, the
   task and their heads. Later edits by that author are allowed but marked as
   made after submission, and do not change what was submitted.
2. **Candidate**: once the assigned annotators have submitted, the candidate is computed from the submitted heads.
   Python and the browser use the same rules and must agree (section 10).
3. **Review** (Review mode, #19): the reviewer steps through conflict items, largest first. For each item: the author
   versions side by side (colors per author), the vote map and the candidate. Choices: take the candidate, take author
   X's version, redraw (in the review layer), mark `unknown` or `ignore`, or send back. Each choice is a signed
   `review.decide` op: target item, input heads, choice, optional note.
4. **Accept**: a signed `review.accept` op names the view, the task, the input heads, the decisions, and the content
   hash of the accepted label set. That op is what promotes the result. Acceptance is atomic: if any decision or check
   fails, the document is left exactly as it was, and a corrected retry works (#127).
5. **Sent back**: the annotators see the reviewer's note on the item, edit, and submit again (new heads). The review
   starts again from the new candidate; earlier decisions are kept where their item did not change.

### 7.3 One format for review records (shared with Review mode, #54)

Review mode (`docs/design/UI-MODES.md`, #54) records one decision per queue item (accept, reject or unsure, with
reasons and a note) for model runs and label documents. The merge records conflict decisions and acceptances. Both use
one record format, so the project file, the JSON and CSV exports and the gold-set check read one thing:

```
review record v1 = {
  v: 1,
  item:     id of the queue item or conflict item,
  subject:  { kind: "model-run" | "labels" | "conflict" | "view-task", ref: run parameters hash | doc_id and content hash
              | conflict id | view and task, heads: input heads, when the subject is collaborative },
  decision: "accept" | "reject" | "unsure"                                   (model runs, label documents)
            | "candidate" | "author" | "redrawn" | "unknown" | "ignore" | "send-back"   (conflict items)
            | "accept-view"                                                  (review.accept),
  author?:  the chosen author's userId (decision "author"),
  reasons?: [chip ids],  note?: text,  view?: the item's view,
  content_hash?, decisions?:   (accept-view: hash of the accepted label set; hashes of the review.decide ops it rests on)
}
```

- **Signed** (in a room): the record is the body of a `review.decide` op (one item) or a `review.accept` op (decision
  `accept-view`) in the reviewer's own log. The reviewer's key, the signature and the clock come from the op.
- **Unsigned local fallback** (no room open, or no key on this origin yet): the same record with
  `reviewer: {name (self-asserted), signed: false}` and `time`, appended to `reviews/records.jsonl` in the project file.
  CSV export flattens the same fields. Unsigned records serve QA and model review, and they are kept, but they never
  promote anything to the gold set (section 9 needs a signed `review.accept` by a key in the manifest). A reviewer who
  later opens a room can re-issue them as signed ops; the signed op cites the unsigned record's `item`.

## 8. Merged export: format and provenance

### 8.1 Where it goes

The project file (#22, PR #59) is a ZIP with `project.json` and label documents under `labels/<name>/`. Its reader
keeps unknown top-level manifest keys, and ignores ZIP entries it does not know, with a warning. It allows at most 16
label documents per file, so one file holds at most 16 merged views. A writer that does not know `collab/` would
therefore drop `collab/logs/*` when it re-saves the file, and with them the signatures: this design depends on #59's
writer keeping them (open question 6). The merge adds:

```
project.json
  labels: [ { name: "merged-<view>", entry: "labels/merged-<view>/document.json", role: "merged" }, ... ]
  collab: {
    authors:  [ { userId, pub, name (self-asserted, may be stripped), first_seen } ],
    reviewers_manifest: { path: "data/gold/manifest.json", version, sha256 } | null,
    logs:     [ { log, entry: "collab/logs/<log>.jsonl", head: [seq, hash] } ],
    merge:    { rule: "majority", params, inputs: [heads], code_version }
  }
labels/merged-<view>/document.json    one allineate.labels document per view (chunks moved out, as #22 does)
collab/logs/<log>.jsonl               the signed ops of each log (authors and reviewers), one per line
```

### 8.2 The merged label document

One document per view. Label set names follow the schema's rule (`^[A-Za-z0-9_-]{1,64}$`, the project file's limit),
so a user id has at most `64 - len(task) - 2` characters (55 for `regions`); the merge refuses a longer one before it
builds anything (#130):

| Label set | Content | Provenance of its voxels or instances |
|---|---|---|
| `<task>__<userId>` (for example `regions__0QxQa9CKK8dPqnHizYqZbF`) | one author's labels, replayed from their logs | `source=human`, `annotator=<userId>`, `tool=allineate.trace` (or the tool that made them), `params = {log, head, key: <compact P-256 public key>, sig: "ecdsa-p256-sha256", identity: {display_name (self-asserted), annotator (the input record's own, when it differs)}}`; `notes` stay the input's |
| `<task>__candidate` | rule output, unreviewed | `source=consensus`, `annotator` = the person who ran the merge, `derived_from` = the authors' ids, `params = {status: "candidate", rule, threshold, min_votes, ignore_policy, inputs}` |
| `<task>` | accepted result | consensus records, split by how each voxel was decided: (a) `params.method = "rule"` (agreement), (b) `"chose"` with `derived_from` = the chosen author's id, (c) `"redrawn"` with the reviewer's own human record in `derived_from`. `annotator` = the reviewer; `params.accept` = the hash of the `review.accept` op. |

Annotations (outlines, points, boxes) keep their author's provenance id. Consensus objects get the consensus records.
A merge takes only the shapes of the sets it takes; a merged file is merged again as one input per person
(`allineate.merge.inputs_of`), and each shape stays once, with its id (#562).
The `uint16` provenance arrays have room for every author and method (up to 65,535 records). The document is committed
with `labels.commit(doc, author=<reviewer userId>, message=...)`.

### 8.3 Verification

The merged document is derived data and is not signed itself. Its correctness rests on checks that anyone can rerun:

1. every op in `collab/logs` verifies (signature, key-to-log binding, `seq` and `prev` chain; #24 section 4.4);
2. replaying each author's logs to their heads gives exactly the `<task>__<userId>` sets (chunk hashes equal);
3. recomputing the candidate with the recorded rule, parameters and heads gives exactly `<task>__candidate`;
4. applying the signed `review.decide` ops to the candidate gives exactly `<task>`, and its content hash equals the one
   in `review.accept`;
5. the accepting key is in the reviewers list of the cited manifest version, and is not one of the authors (gold).

`allineate.merge.verify(project)` runs all five and reports the first failure of each. The security review's #25 text asks to
keep signatures in the merged export so that the gold set records who made what. Checks 1, 4 and 5 do that.

Privacy (security review, #22 text): on export, list what the file contains (names, keys, times, positions) and offer
to strip names. Names live only in removable fields: `annotator`, version and history `author`, and `params.identity`
(display names and original annotators, #129). A save without names clears those and lists what stays: free text,
the pseudonymous user ids in set names, and the keys and signatures, because attribution depends on them. The room
secret and passphrase are never exported.

## 9. How merged labels enter the gold set

1. **Gold tasks fix the grid.** A gold room is opened from a gold-set manifest entry that names a snapshot-bank view
   (`snapshot_id`). Its `grid.set` is the bank view's level and box, not whatever the zoom picked. Otherwise
   `truth_from_documents` (#16) refuses the document, because it checks that the document's shape equals the view's.
   Ad hoc rooms on other regions are cropped at export: `allineate.merge.crop_to_view(doc, view)` builds a document with the
   view's `VolumeRef` and copies the labels inside it.
2. **Only accepted sets.** The truth for a view and task is the `<task>` set of a merged document whose acceptance
   passes `verify` and the gate of 9.7 (reviewer listed in the manifest, independent, signed). Candidate sets and
   author sets never serve as truth. Author sets are kept in the same document, and the agreement module (section 5)
   reads them.
3. **No weak sources.** The accepted set contains only `human` and `consensus` records, so
   `evaluation_labels(doc, task, strict=True)` passes. Pseudo-labels and program outputs never vote, never fill gaps,
   and never break ties (DECISION-pseudo-labels.md, points 3 and 4).
4. **Manifest entry**: `doc_id`, `content_hash`, version number, `snapshot_id`, task, the authors' fingerprints, the
   reviewer's fingerprint, the hash of the `review.accept` op, the guideline version (QA.md cites guidelines in
   provenance `params`), and the merge rule with its parameters.
5. **Changes** are new versions (`labels.commit`, with a message), so reports can cite the gold-set version and the
   document hashes they used (QA.md checklist).
6. **Training views** (the 20% double-annotated in QA.md) follow the same flow without the blind and third-person rules.
   Training targets use the accepted set where it exists. Elsewhere, each author's labels are used, with conflict voxels
   at weight 0. `merge_for_training` then adds weak labels only where no human label exists, as it does today.
7. **The gold gate** (9.7) decides, for one document and task, whether the accepted set may enter the gold set. Local
   review never needs it.

### 9.7 The gold gate: checks and fixtures

Local review stops at an accepted set. The gold loader adds a gate, `allineate.merge.gold_problems(doc, task, manifest=...,
accept_op=..., verify_signature=...)`, which returns every reason a document may not enter the gold set (empty: it
may), and `gold_labels(...)`, which raises with those reasons or returns the strict evaluation labels. The gate checks,
in this order:

| # | Check | Refused when |
|---|---|---|
| G1 | manifest entry | the manifest has no single entry for the document's `doc_id` and the task |
| G2 | content hash | the entry's `content_hash` differs from the document's (`LabelDocument.content_hash`): changed after listing |
| G3 | accepted set only | there is no accepted `<task>` set (a candidate or author set is named), strict evaluation refuses it, or a record behind it is not an accepted consensus record |
| G4 | one reviewer | the acceptance records name more than one reviewer, or another one than the entry |
| G5 | authorized | the reviewer is not in the manifest's reviewers list |
| G6 | independent | an acceptance record says `self_review`, or the reviewer has an author layer or a `human` record in the document (other than their own review records) |
| G7 | signed | the acceptance records do not all cite the entry's `review.accept` hash, no op with that hash is given, the op names another task or a key other than the reviewer's in the manifest, or its signature does not verify |

Fixtures the gate must pass (`tests/test_merge_gold.py` in #63; each negative asserts the reason of its own check):

- positive control: two authors, a third person from the reviewers list adjudicates the conflict, the acceptance cites
  the hash of its `review.accept` op, the manifest entry has the document's hash; with a signature verifier, the gate
  returns nothing and `gold_labels` equals `evaluation_labels(strict=True)`;
- self-review: one of the authors accepts outside gold mode; `evaluation_labels(strict=True)` still returns the labels
  (local review), and the gate refuses it (G6);
- changed document: a voxel of an author set changes after the manifest entry was written (G2, the only reason);
- unlisted reviewer (G5), no manifest entry (G1), an entry naming another reviewer (G4), an acceptance without the op
  hash, a different op, an op with another key, a bad signature (G7), and candidate or author sets (G3).

**Until signature verification exists (M5), nothing is gold.** Without `verify_signature`, G7 refuses every document
and says that verification is not implemented; for the positive control that is the only reason (a test checks it).
The other checks still run, so the list of reasons is complete. The positive control passes only with the test's
stand-in verifier.

## 10. Implementation plan and tests

| Step | Deliverable | Depends on |
|---|---|---|
| M1 | `src/allineate/merge.py`: common grid, semantic vote (3.2) with hierarchy (3.3), coverage (4.1), matching and clusters (4.2), merged document builder (8.2), `crop_to_view`. pytest. | `labels.py` |
| M2 | `allineate.evaluate.agreement`: pairwise and N-annotator agreement (5), report section, model-vs-each-annotator table. pytest; the harness's synthetic fixtures. | M1, #16 |
| M3 | `packages/collab` (TypeScript): the same semantic vote over rendered chunks for the Review preview; shared-layer ops with `deps`, LWW with history, ordered stroke set, conflict detection (6). Vitest. Parity tests against Python on golden fixtures. | #24 P1 and P4 |
| M4 | Review mode UI (#19): conflict queue, side-by-side author versions, decide, accept, send back; `submit` in gold mode; review records (7.3), signed in a room and unsigned otherwise. | M3, #19 |
| M5 | Merged export into the project file (8.1) and `allineate.merge.verify` (8.3); ECDSA verification through `cryptography` (a new optional extra `collab`). | M1, #22 |
| M6 | Gold-set manifest support: reviewers list, entries (9.4), the gate of 9.7 in the harness's truth loader. The gate and its fixtures exist (#63, `gold_problems`); it refuses everything until M5 supplies signature verification, and the harness does not call it yet. | M5, #16 |
| M7 | `SCHEMA.md` 1.1.0: the `properties.complete` coverage convention; label-set naming `<task>__<author>`, `__candidate`. Documentation only. | M1 |

Tests (each step lands with its tests):

- **Vote rules**: every row of the table in 3.2 as a unit case; `ignore_policy="vote"`; quorum; `threshold` 2/3;
  erase means abstain (a subtract stroke never produces background); hierarchy derivation (`layer_2` against `layer_3`
  gives `regions=cortex`).
- **Invariance**: the candidate does not change when the authors are permuted, or when the same strokes arrive in
  another order (property test over random inputs).
- **Matching**: hand-made masks with a known optimal assignment where greedy and Hungarian differ; points at the
  distance threshold; a cluster that would take two objects from one author is refused; objects outside shared coverage
  never count as misses.
- **Agreement**: Krippendorff's alpha on the worked example of Krippendorff (2011), "Computing Krippendorff's
  Alpha-Reliability" (4 observers, 12 units, 40 pairable values): nominal alpha 0.743, the published value. It was
  checked once, with a throwaway script that is not in the repository, while writing this design; M2's test pins it.
  Two annotators give the same Dice and kappa as `semantic_agreement`. Model-vs-annotator rows equal the accuracy
  code's numbers on the same arrays.
- **Concurrency** (M3): two simulated reviewers change the class of one outline concurrently. Both versions are kept,
  the later one is shown, and a conflict item exists. A delete and an update are concurrent: the update survives with
  a conflict item. Overlapping concurrent strokes of different classes render identically on every replica, and the
  overlap is in the conflict mask. The `MemoryTransport` with dropped, duplicated and reordered messages (#24 T5)
  converges to identical layers.
- **Export and verify** (M5): round trip of a three-author, one-reviewer project passes `verify`. Each tampering fails
  its own check: a changed voxel in an author set (2), a changed parameter (3), a changed accepted voxel (4), an op with
  a bad signature (1), an acceptance by a key outside the manifest or by one of the authors (5).
- **Gold entry** (M6): the fixtures of 9.7 (positive control; self-review; changed document; unlisted reviewer,
  missing entry, unsigned or wrongly signed acceptance; candidate and author sets). A verified accepted set loads
  through `truth_from_documents(strict=True)`; a document with a pseudo record is refused. The cropped document's shape
  equals the bank view's. An unsigned review record never promotes a set.
- **Clock bound** (M3): an op whose clock is 61 s ahead of the receiver's is not applied and its author is flagged; one
  10 s ahead is applied; replicas whose clocks differ by 10 s converge to the same layer.
- **Re-save** (M5, with #59): opening and saving a merged project file with #59's writer keeps every `collab/` entry
  byte for byte, and `verify` still passes.
- **End to end** (with #24's harness): two Playwright contexts annotate one bank view blind and submit. A third, listed
  as reviewer, sees the same number of conflict items as `allineate.merge` computes, decides them, and accepts. The exported
  file passes `verify` in Python.

## 11. Open questions and decisions that need a person

Questions 1, 2, 3 and 5 are open for the maintainer and the annotation lead (the review of PR #57 lists them); the design
states proposals, not decisions. Question 6 is a dependency on #59 rather than a choice.

1. **Defaults**: `ignore` veto, strict majority, `min_votes = 2`, IoU 0.5, point radius 0.5 x the nucleus diameter.
   The annotation lead should confirm these before the first gold round. They are recorded with every candidate, so they
   can change later without ambiguity.
2. **Reviewer governance**: is the reviewers list in the gold-set manifest (git) the right anchor, and who maintains it?
   This is the maintainer's decision. A proposal: keep the list in one file (for example `data/gold/manifest.json`),
   owned in CODEOWNERS by the annotation lead and a maintainer, with branch protection that requires a code owner's
   review, so the list changes only through a reviewed pull request and git history records who added each key. The
   gate of 9.7 reads whatever list the manifest holds; it does not decide who may edit it.
3. **Identity**: are pseudonymous key fingerprints, with a list kept by the lead, enough for gold provenance? Or should
   keys be bound to ORCID or GitHub (#24 section 5)?
4. **Confidence**: should per-object confidence ever weight votes, for example after a calibration study? Off by default
   here.
5. **Coverage convention** (`properties.complete` on a background box or polygon): adopt it in `SCHEMA.md` 1.1.0, or
   prefer a dedicated annotation type in a later major version?
6. **Project file (a dependency on #59's writer)**: #59 ignores ZIP entries that the manifest does not reference and keeps
   only unknown top-level manifest keys, so a writer unaware of `collab/` drops `collab/logs/*` and the review records
   on re-save. #59 must either list `collab/` (and `reviews/`) as known prefixes or keep every unreferenced entry as it
   is. Until it does, a merged project must not be re-saved by an older writer. This design assumes #59's layout:
   `labels/<name>/document.json`, unknown manifest keys kept, at most 16 label documents.
