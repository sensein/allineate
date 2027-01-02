# Gallery in Open (#703)

- [x] Use the existing selection bar for dataset cards and file lists. Keep list order, even for mixed stains and repeated names. Closing returns to the unchanged selection.
- [x] Build one temporary Neuroglancer scene per page with independent cameras. Read only this page. Use a frame-local file map so gallery inputs cannot replace the main image.
- [x] Apply Display's Auto per image from its own pixels. Allow returning to the original display. Ignore late reads after paging or closing.
- [x] Test duplicate names, ordering, partial pages, different image types and Auto. Check with a browser.
