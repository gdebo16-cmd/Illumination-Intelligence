// The picture models in Prism's "Model" dropdown.
//
// The list itself lives with the suite's other model lists, in core/models/painters.ts, because core
// reads it too (core/models/job-models.ts decides which painter a Flicker's picture job uses). It is
// passed on from here so Prism's own files keep one place to import from.

export * from '../../../core/models/painters.ts';
