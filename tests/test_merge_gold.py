"""Gold eligibility of a merged document (design #25, sections 7.1, 8.3 check 5 and 9.7; step M6). Local review keeps
working with any accepted set, a self-reviewed one included; the gold set needs an independent reviewer from the
manifest, a signed acceptance and a manifest entry with the document's content hash.

Signature verification (ECDSA P-256, design step M5) is not implemented, so ``gold_problems`` refuses every document
unless a verifier is passed. The positive control passes ``TEST_VERIFIER``, which only stands in for that check."""
import pytest

from allineate import labels as L
from allineate import merge as M

DATE = "2026-12-19"
VOL = L.VolumeRef(shape=(1, 1, 2), voxel_size_um=(1.0, 1.0, 1.0), dandiset="000108", asset="sub-X/x.ome.zarr")
TIE = (slice(0, 1), slice(0, 1), slice(1, 2))
OP = {"op": "review.accept", "view": "bank-view-7", "task": "regions", "heads": {"alice": [4, "h4"], "bob": [2, "h2"]},
      "key": "pub-erin", "sig": "signature-made-by-the-test"}
ACCEPT = M._accept_op_hash(OP)
UNSIGNED = "signature verification (design step M5) is not implemented yet"


def TEST_VERIFIER(op):  # stands in for ECDSA verification over the op (M5); a real verifier checks op["sig"]
    return op.get("sig") == "signature-made-by-the-test"


def merged():
    docs = {}
    for author, classes in (("alice", ("cortex", "cortex")), ("bob", ("cortex", "white_matter"))):
        d = L.LabelDocument(VOL, doc_id=f"layer-{author}")
        pid = d.add_provenance("human", annotator=author, date=DATE)
        d.add_label_set("regions", "regions", (1, 1, 2))
        for x, c in enumerate(classes):
            d.paint("regions", (slice(0, 1), slice(0, 1), slice(x, x + 1)), c, pid)
        docs[author] = d
    return M.merge_documents(docs, merged_by="dave", date=DATE, doc_id="gold-view-7")


def manifest(doc, reviewer="erin", accept=ACCEPT, reviewers=(("erin", "pub-erin"), ("alice", "pub-alice"))):
    return {"reviewers": [{"id": i, "key": k} for i, k in reviewers],
            "entries": [{"doc_id": doc.doc_id, "task": "regions", "content_hash": doc.content_hash(),
                         "reviewer": reviewer, "accept": accept}]}


def adjudicated(reviewer="erin", **kw):
    res = merged()
    M.accept(res, "regions", reviewer=reviewer, date=DATE, accept_hash=ACCEPT, require_decided=True,
             decisions=[M.Decision("author", region=TIE, author="bob")], **kw)
    return res.doc


def test_positive_control_an_independently_adjudicated_signed_listed_document_is_gold():
    doc = adjudicated(gold=True)
    m = manifest(doc)
    assert M.gold_problems(doc, "regions", manifest=m, accept_op=OP, verify_signature=TEST_VERIFIER) == []
    gold = M.gold_labels(doc, "regions", manifest=m, accept_op=OP, verify_signature=TEST_VERIFIER)
    assert gold.tolist() == L.evaluation_labels(doc, "regions", strict=True).tolist() == [[[5, 6]]]


def test_without_signature_verification_nothing_is_gold_yet_and_that_is_the_only_reason():
    doc = adjudicated(gold=True)
    problems = M.gold_problems(doc, "regions", manifest=manifest(doc), accept_op=OP)
    assert len(problems) == 1 and UNSIGNED in problems[0]
    with pytest.raises(M.GoldError, match="not implemented yet"):
        M.gold_labels(doc, "regions", manifest=manifest(doc), accept_op=OP)


def test_negative_self_review_is_usable_locally_but_never_gold():
    doc = adjudicated(reviewer="alice")  # outside gold mode: allowed, and recorded
    recs = [p for p in doc.provenance.values() if L.is_accepted_consensus(p)]
    assert recs and all(p.params["self_review"] for p in recs)
    assert L.evaluation_labels(doc, "regions", strict=True).tolist() == [[[5, 6]]]  # local review and training
    op = dict(OP, key="pub-alice")
    m = manifest(doc, reviewer="alice", accept=M._accept_op_hash(op))
    for p in recs:
        p.params["accept"] = m["entries"][0]["accept"]
    m["entries"][0]["content_hash"] = doc.content_hash()
    problems = M.gold_problems(doc, "regions", manifest=m, accept_op=op, verify_signature=TEST_VERIFIER)
    assert any("self-review" in p for p in problems) and any("also an author" in p for p in problems)
    with pytest.raises(M.GoldError, match="self-review"):
        M.gold_labels(doc, "regions", manifest=m, accept_op=op, verify_signature=TEST_VERIFIER)


def test_negative_a_document_changed_after_it_was_listed_is_refused():
    doc = adjudicated(gold=True)
    m = manifest(doc)
    doc.label_sets["regions__bob"].labels.set((slice(0, 1), slice(0, 1), slice(0, 1)), L.class_id("white_matter"))
    problems = M.gold_problems(doc, "regions", manifest=m, accept_op=OP, verify_signature=TEST_VERIFIER)
    assert problems == ["the document's content hash differs from its manifest entry (changed after it was listed)"]


def test_negative_unlisted_reviewer_missing_entry_unsigned_records_wrong_op_and_bad_signature():
    doc = adjudicated(gold=True)
    m = manifest(doc)
    ok = {"manifest": m, "accept_op": OP, "verify_signature": TEST_VERIFIER}

    def problems(**kw):
        return M.gold_problems(doc, "regions", **{**ok, **kw})

    assert any("not in the manifest's reviewers" in p for p in problems(manifest=manifest(doc, reviewers=())))
    assert any("0 entries" in p for p in problems(manifest={"reviewers": m["reviewers"], "entries": []}))
    assert any("names reviewer 'frank'" in p for p in problems(manifest=manifest(doc, reviewer="frank")))
    assert any("no review.accept op" in p for p in problems(accept_op=dict(OP, view="another view")))
    assert any("no review.accept op" in p for p in problems(accept_op=None))
    assert any("does not verify" in p for p in problems(verify_signature=lambda op: False))
    other = dict(OP, key="pub-mallory")  # signed with a key that is not the reviewer's
    res = merged()
    M.accept(res, "regions", reviewer="erin", gold=True, date=DATE, accept_hash=M._accept_op_hash(other),
             decisions=[M.Decision("author", region=TIE, author="bob")])
    m = manifest(res.doc, accept=M._accept_op_hash(other))
    got = M.gold_problems(res.doc, "regions", manifest=m, accept_op=other, verify_signature=TEST_VERIFIER)
    assert got == ["the review.accept op does not name this task and the reviewer's key from the manifest"]
    unsigned = merged()  # an acceptance without the hash of a signed op
    M.accept(unsigned, "regions", reviewer="erin", gold=True, date=DATE, decisions=[M.Decision("author", region=TIE,
                                                                                               author="bob")])
    got = M.gold_problems(unsigned.doc, "regions", manifest=manifest(unsigned.doc), accept_op=OP,
                          verify_signature=TEST_VERIFIER)
    assert any("do not all cite" in p for p in got)


def test_negative_candidate_and_author_sets_and_unaccepted_records_are_never_gold():
    res = merged()
    doc = res.doc
    m = manifest(doc)
    for name in ("regions__candidate", "regions__alice"):
        assert any("no accepted set" in p for p in M.gold_problems(doc, name, manifest=m))
    assert any("no accepted set" in p for p in M.gold_problems(doc, "regions", manifest=m))
