# Section gallery in Explore (#703)

Find focal staining across a series, then open one section for inspection.
Keep the working image and annotations intact until a section is chosen.

- [x] Build pages in the order of the section map for the current series and contrast.
- [x] Generate one Neuroglancer scene per page in the browser. Use one layer group
      per section, with its own center and zoom. No registration is implied.
- [x] Offer 4, 9, 16 or 25 pictures. Read only the requested page. A failed image
      should identify the missing section and leave the other images usable.
- [x] Test series selection, partial pages and the scene layout. Check a real series in Explore.
