# Release notes

What changes for people using the deployed site (https://sensein.github.io/allineate/), newest first. Developer details
are in [docs/dev/ARCHITECTURE.md](dev/ARCHITECTURE.md).

## Next deploy

### Virtual volumes are served by the tab that opened them (page tokens, issue #73)

Every virtual volume URL (the stitched slab, model segmentations, painted labels) now names the Neuroglancer tab that
serves it: `virtual/<page token>/slab/...` instead of `virtual/slab/...`. Each tab registers its token with the service
worker, which sends that tab's requests to it and to no other window.

- **Reload tabs that were open during the deploy.** A tab left open keeps running the old page. Once the new service
  worker takes over, that tab's virtual volume URLs carry no token and answer 400 ("the URL names no page"), so its
  image and model layers stop loading. Reloading the tab fixes it. Nothing is lost that a link would not restore:
  painted labels that were not exported or saved in a project file are lost with any reload.
- **Shared links made before the deploy still open.** The tab that opens one points its volumes at itself (and at this
  site, for links from the pilot's URLs).
- A link that carries Python code asks for approval only in the tab that opens it, never in the tab that made it.
