"""Put this site's scripts into Neuroglancer's index.html (called by scripts/assemble_pages.sh).

    python3 scripts/inject_ng_scripts.py <assembled site>/ng/index.html

- the page-token script (../ng-token.js) right after the opening <head ...> tag, before Neuroglancer's own scripts
  (issue #73). The tag is found by an HTML parser, so attributes, upper case and comments do not fool it. A page without
  a <head> tag fails the assembly: the script would otherwise land before the doctype and switch the page to quirks mode.
  Content Security Policy and referrer <meta> elements directly after the tag (issue #71's inject_csp.mjs puts them
  first in <head>) stay first: the script goes after them, so the policy covers it whichever script runs first.
- the hook module (../ng-hook.js) before the last </body>, or at the end without one.
Running it again changes nothing. Standard library only, Python 3.6 and later (the system python3 of some clusters).
"""
import re
import sys
from html.parser import HTMLParser

TOKEN = '<script src="../ng-token.js"></script>'
HOOK = '<script type="module" src="../ng-hook.js"></script>'
# policy <meta> elements that must stay ahead of every script (a CSP <meta> applies only to what follows it)
_POLICY_META = re.compile(r'\s*<meta\s+(?:http-equiv\s*=\s*"content-security-policy"|name\s*=\s*"referrer")[^>]*>', re.IGNORECASE)


class _HeadTag(HTMLParser):
    """Finds where the first <head> start tag ends, as (line, column) of the parsed text."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.end = None  # (line, column)

    def handle_starttag(self, tag, attrs):
        if tag == "head" and self.end is None:
            line, col = self.getpos()
            self.end = (line, col + len(self.get_starttag_text() or ""))


def inject(html):
    """The page with both scripts in place; ValueError when it has no <head> tag."""
    if TOKEN not in html:
        p = _HeadTag()
        p.feed(html)
        p.close()
        if p.end is None:
            raise ValueError("Neuroglancer's index.html has no <head> tag: cannot put the page-token script before its scripts")
        line, col = p.end                           # the parser counts lines by "\n" only
        at = ([0] + [m.end() for m in re.finditer("\n", html)])[line - 1] + col
        while True:                                 # after the policy <meta> elements that lead the head, if any
            m = _POLICY_META.match(html, at)
            if not m:
                break
            at = m.end()
        html = html[:at] + TOKEN + html[at:]
    if HOOK not in html:
        ends = [m.start() for m in re.finditer(r"</body\s*>", html, re.IGNORECASE)]
        html = html[: ends[-1]] + HOOK + html[ends[-1]:] if ends else html + HOOK
    return html


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    with open(args[0], encoding="utf-8") as f:
        html = f.read()
    try:
        out = inject(html)
    except ValueError as e:
        print(f"inject_ng_scripts: {args[0]}: {e}", file=sys.stderr)
        return 1
    if out != html:
        with open(args[0], "w", encoding="utf-8") as f:
            f.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
