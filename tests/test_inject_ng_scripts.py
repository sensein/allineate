"""scripts/inject_ng_scripts.py (assemble_pages.sh): our scripts go into Neuroglancer's index.html at the right places (issue #73)."""
import importlib.util
import pathlib
import re

import pytest

_spec = importlib.util.spec_from_file_location(
    "inject_ng_scripts", pathlib.Path(__file__).resolve().parents[1] / "scripts" / "inject_ng_scripts.py")
I = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(I)

NG = ('<!doctype html><html><head><meta charset="utf-8"><title>neuroglancer</title><script defer src="main.js"></script>'
      '<link href="main.css" rel="stylesheet"></head><body></body></html>')


def test_token_script_first_in_head_and_hook_at_the_end_of_body():
    out = I.inject(NG)
    assert out.startswith("<!doctype html><html><head>" + I.TOKEN + '<meta charset="utf-8">')
    assert out.index(I.TOKEN) < out.index("main.js") and out.endswith(I.HOOK + "</body></html>")
    assert I.inject(out) == out                                   # running it again changes nothing


def test_the_real_head_tag_with_attributes_upper_case_and_lines_not_a_comment():
    page = ('<!DOCTYPE html>\n<!-- <head> in a comment -->\n<HTML lang="en">\n<HEAD data-x="1">\n'
            '<script defer src="main.js"></script>\n</HEAD>\n<BODY></BODY>\n</HTML>\n')
    out = I.inject(page)
    assert out.startswith("<!DOCTYPE html>\n<!-- <head> in a comment -->\n")   # not before the doctype (quirks mode)
    assert '<HEAD data-x="1">' + I.TOKEN + "\n<script defer" in out
    assert I.HOOK + "</BODY>" in out


# what issue #71's scripts/inject_csp.mjs puts first in <head> (branch issue-71-csp): the policy, then the referrer policy
CSP = ('<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'">'
       '<meta name="referrer" content="no-referrer">')


def _inject_csp(html):
    """inject_csp.mjs's rule: drop any earlier copy, then the two <meta> elements right after the <head ...> tag."""
    html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>\n?', "", html, flags=re.IGNORECASE)
    html = re.sub(r'<meta name="referrer"[^>]*>\n?', "", html, flags=re.IGNORECASE)
    m = re.search(r"<head(\s[^>]*)?>", html, re.IGNORECASE)
    return html[: m.end()] + CSP + html[m.end():]


@pytest.mark.parametrize("csp_first", [True, False])
def test_policy_meta_stays_ahead_of_the_token_script_in_either_order(csp_first):
    # the combined assembly (#92 with #93): CSP and referrer <meta> first, then ng-token.js, then Neuroglancer's scripts,
    # each once, whichever of the two steps runs first
    out = I.inject(_inject_csp(NG)) if csp_first else _inject_csp(I.inject(NG))
    assert out.startswith("<!doctype html><html><head>" + CSP + I.TOKEN + '<meta charset="utf-8">')
    assert out.count(I.TOKEN) == 1 and out.count(CSP) == 1 and out.index(I.TOKEN) < out.index("main.js")
    assert I.inject(out) == out and _inject_csp(out) == out


@pytest.mark.parametrize("page", ["<!doctype html><html><body><header>x</header></body></html>", "<script src='main.js'></script>", ""])
def test_a_page_without_a_head_tag_fails_the_assembly(page, tmp_path, capsys):
    with pytest.raises(ValueError, match="no <head> tag"):
        I.inject(page)
    f = tmp_path / "index.html"
    f.write_text(page)
    assert I.main([str(f)]) == 1 and f.read_text() == page
    assert "no <head> tag" in capsys.readouterr().err


def test_cli_writes_the_file(tmp_path):
    f = tmp_path / "index.html"
    f.write_text(NG)
    assert I.main([str(f)]) == 0 and f.read_text() == I.inject(NG)
    assert I.main([]) == 2
