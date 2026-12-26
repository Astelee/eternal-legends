'use strict';

const CONTINUE_SELECTION = String.raw`this._vdata.towerIndex==this._vdata.maxIndex&&2!=this._vdata.pass?this.cMazeOpt.setSelectedIndex(2):this._vdata.towerIndex<this._vdata.maxIndex&&this.cMazeOpt.setSelectedIndex(3)`;
const ACTIVE_NEXT_FLOOR_CONTINUE_SELECTION = String.raw`(this._vdata.towerIndex==this._vdata.maxIndex&&2!=this._vdata.pass||this._vdata.towerIndex>this._vdata.maxIndex)?this.cMazeOpt.setSelectedIndex(2):this._vdata.towerIndex<this._vdata.maxIndex&&this.cMazeOpt.setSelectedIndex(3)`;

function patchMazeContinueClientBundle(source) {
  const contents = String(source);
  if (contents.includes(ACTIVE_NEXT_FLOOR_CONTINUE_SELECTION)) return contents;

  const occurrences = contents.split(CONTINUE_SELECTION).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one native Maze continue selector, found ${occurrences}`);
  }

  const patched = contents.replace(CONTINUE_SELECTION, ACTIVE_NEXT_FLOOR_CONTINUE_SELECTION);
  if (patched.split(ACTIVE_NEXT_FLOOR_CONTINUE_SELECTION).length - 1 !== 1) {
    throw new Error('Native Maze continue selector patch was not unique');
  }
  return patched;
}

module.exports = { patchMazeContinueClientBundle };
