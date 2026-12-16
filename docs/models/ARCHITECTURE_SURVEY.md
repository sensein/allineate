# Architecture survey (issue #9)

This is the deliverable path named in issue #9. The survey itself is
[`docs/survey/ZOOM-SURVEY.md`](../survey/ZOOM-SURVEY.md): how image statistics change with zoom level and content in the
snapshot bank, and a recommendation for the scale-adaptive model (#13) with the evidence behind each choice.

Status: the statistics and the probe of input transforms are done. Still open for #9:

- small U-Nets per level, to test scale conditioning and multi-level input with a real model;
- a blob-presence probe;
- inference cost in the browser;
- review by the model leads.
