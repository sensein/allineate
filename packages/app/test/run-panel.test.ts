import { describe, expect, it } from 'vitest';
import { factLines, type PanelRegion } from '../src/modes/annotate-panel.js';
import { inputName, modelName, resultLines, runLabels, warnText, type RunLabel } from '../src/modes/run-panel.js';

const cortex: RunLabel = { task: 'regions', cls: 5, label: { source: 'list', list: 'regions', text: 'cortex', class: 5 } };
const typed: RunLabel = { task: 'regions', cls: 5, label: { source: 'text', text: 'hilus', class: 5 } };

describe('what the Run tab says', () => {
  it('names a model without what is on its card, and warns', () => {
    expect(modelName({ label: 'Tissue: 3-D U-Net draft (ONNX; agrees with rule-made labels)' })).toBe('Tissue: 3-D U-Net draft');
    expect(warnText({ status: 'experimental', training_data: 'weak labels only, no human labels' })).toBe(
      'Experimental. It learned from labels made by rules, not by people. Check every result.',
    );
    expect(warnText({ status: 'accepted', training_data: 'x' } as never)).toBe('Check every result.');
  });
  it('gives the stain where the name of the layer does not', () => {
    expect(inputName({ layer: 'YO', stain: 'YO', shown: true })).toBe('YO');
    expect(inputName({ layer: 'slab', stain: 'YO', shown: true })).toBe('YO, slab');
    expect(inputName({ layer: 'mine', stain: '', shown: true })).toBe('mine');
  });
  it('says what a run found, what it left out, and what it did not see', () => {
    expect(resultLines({ found: 2, plane: 9 })).toEqual(['2 shapes found on plane 9.']);
    expect(resultLines({ layers: ['a'], objects: 1234, planes: 9, partial: { used: 2, tiles: 8 } })).toEqual([
      '1,234 objects found on 9 planes.',
      'It is a layer over the image. Nobody has checked it.',
      'Only part of the view was run: 2 of 8 tiles. Zoom in, then run again.',
    ]);
    expect(resultLines({ layers: ['a', 'b'] })).toEqual(['2 results added.', 'They are layers over the image. Nobody has checked them.']);
    expect(resultLines({ layers: [] })).toEqual(['The code added no layer.']);
    expect(resultLines({ found: 0, plane: 9, small: 1 })).toEqual(['Nothing found on plane 9.', '1 smaller piece left out.']);
    expect(resultLines({ found: 1, plane: 9, more: 3, holes: 2, partial: { used: 2, tiles: 8 } })).toEqual([
      '1 shape found on plane 9.',
      '3 more were left out. These are the largest.',
      'An outline cannot have holes: 2 holes not shown.',
      'Only part of the view was run: 2 of 8 tiles. Zoom in, then run again.',
    ]);
    expect(resultLines({ stopped: true })).toEqual(['Stopped. Nothing was added.']);
    expect(resultLines({ error: 'no' })).toEqual(['no']);
  });
});

describe('the label of what a run finds', () => {
  it('is ours: tissue first, then those of the label set, each once', () => {
    const l = runLabels({ outputs: { type: 'semantic', classes: ['tissue'] } }, [typed, cortex, cortex]);
    expect(l.map((x) => x.label.text)).toEqual(['tissue', 'hilus', 'cortex']);
    expect(l[0]).toMatchObject({ task: 'tissue', cls: 4 });
  });
  it('is never the text of a model', () => {
    for (const bad of ['<b>x</b>', 'constructor', '__proto__'])
      expect(runLabels({ outputs: { type: 'semantic', classes: [bad] } }, [cortex])).toEqual([cortex]);
  });
});

describe('a kept shape', () => {
  it('says that a model found it, and who kept it', () => {
    const r = {
      label: cortex.label,
      axis: 'z',
      plane: 9,
      planes: [9, 9],
      closed: true,
      run: true,
      drawnHere: true,
    } as unknown as PanelRegion;
    expect(factLines(r, 'YO')[1]).toBe('found by a model, kept by you');
    expect(factLines({ ...r, drawnHere: false, author: 'AB', loaded: true }, 'YO')[1]).toBe('found by a model, kept by AB · from a file');
    expect(factLines({ ...r, drawnHere: false }, 'YO')[1]).toBe('found by a model, no name given');
  });
});
