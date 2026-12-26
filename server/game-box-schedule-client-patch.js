'use strict';

const GAME_BOX_CACHED_OPEN_STATE =
  'e.isOpen=Iv.Instance.model.getGameBoxOpenState(e.type),this._infos.push(e)';
const GAME_BOX_SCHEDULE_OPEN_STATE =
  'e.isOpen=Iv.Instance.checkGameOpen(e.type),this._infos.push(e)';
const GAME_BOX_TEMPORARY_GEM_MAZE_OPEN_STATE =
  'e.isOpen=5===e.type||Iv.Instance.checkGameOpen(e.type),this._infos.push(e)';
const CONNECT_WINDOW_SHOW =
  'show(){super.show(),this.view&&(this.onGameBoxInfoUpdate(),this.data.needResumeGame&&this.data.resumeGame())}';
const CONNECT_WINDOW_SHOW_WITH_REFRESH =
  'show(){super.show(),this.view&&(Iv.Instance.sendGameBoxOpRequest(_v.Connect,cv.GET_MSG),this.onGameBoxInfoUpdate(),this.data.needResumeGame&&this.data.resumeGame())}';
const CONNECT_LEVEL_CLEAR =
  'onLevelClear(t){this.view&&this.view.onLevelClear(t)}';
const CONNECT_LEVEL_CLEAR_WITH_SETTLEMENT =
  'onLevelClear(t){t&&this._settledConnectLevel!==t&&(this._settledConnectLevel=t,Iv.Instance.sendGameBoxOpRequest(_v.Connect,cv.PASS_GAME,t.difficulty,t.difficultyConfig?t.difficultyConfig.rewardScore:0,!0)),this.view&&this.view.onLevelClear&&this.view.onLevelClear(t)}';
const CONNECT_GAME_OVER =
  'onGameOver(t){if(t&&this.view){const e=t.difficultyConfig?t.difficultyConfig.rewardScore:0;Iv.Instance.sendGameBoxOpRequest(_v.Connect,cv.PASS_GAME,t.difficulty,e,!0),this.view.onGameHelpViewUpdate(!0)}}';
const CONNECT_GAME_OVER_IDEMPOTENT =
  'onGameOver(t){t&&(this._settledConnectLevel!==t&&(this._settledConnectLevel=t,Iv.Instance.sendGameBoxOpRequest(_v.Connect,cv.PASS_GAME,t.difficulty,t.difficultyConfig?t.difficultyConfig.rewardScore:0,!0)),this.view&&this.view.onGameHelpViewUpdate(!0))}';
const CONNECT_LEVEL_PAIR_CLEAR =
  'get isCleared(){return this.isAllAvatarConnected}';
const CONNECT_LEVEL_FULL_GRID_CLEAR =
  'get isCleared(){return this.isAllCovered&&this.isAllAvatarConnected}';
const CONNECT_CONFIG_BUY_LIMIT =
  'this._configDailyBuyTimes=Number(t[1])';
const CONNECT_CONFIG_BUY_LIMIT_100 =
  'this._configDailyBuyTimes=100';

function replaceOnce(contents, before, after, label) {
  const occurrences = contents.split(before).length - 1;
  if (occurrences === 0 && contents.includes(after)) return contents;
  if (occurrences !== 1) {
    throw new Error(`Expected one 4.2 ${label}, found ${occurrences}`);
  }
  return contents.replace(before, after);
}

function patchGameBoxScheduleBundle(source) {
  let contents = String(source);
  contents = replaceOnce(contents, GAME_BOX_CACHED_OPEN_STATE, GAME_BOX_SCHEDULE_OPEN_STATE,
    'Game Hall open-state assignment');
  if (process.env.LOCAL_GEM_MAZE_TEST_MODE === '1') {
    contents = replaceOnce(contents, GAME_BOX_SCHEDULE_OPEN_STATE,
      GAME_BOX_TEMPORARY_GEM_MAZE_OPEN_STATE, 'temporary local Treasure Hunt availability');
  }
  contents = replaceOnce(contents, CONNECT_WINDOW_SHOW, CONNECT_WINDOW_SHOW_WITH_REFRESH,
    'Sylph Sticker window refresh hook');
  contents = replaceOnce(contents, CONNECT_LEVEL_CLEAR, CONNECT_LEVEL_CLEAR_WITH_SETTLEMENT,
    'Sylph Sticker level-clear settlement hook');
  contents = replaceOnce(contents, CONNECT_GAME_OVER, CONNECT_GAME_OVER_IDEMPOTENT,
    'Sylph Sticker result settlement callback');
  contents = replaceOnce(contents, CONNECT_LEVEL_FULL_GRID_CLEAR, CONNECT_LEVEL_PAIR_CLEAR,
    'Sylph Sticker connected-pair clear rule');
  contents = replaceOnce(contents, CONNECT_CONFIG_BUY_LIMIT, CONNECT_CONFIG_BUY_LIMIT_100,
    'Sylph Sticker client purchase limit');
  return contents;
}

module.exports = { patchGameBoxScheduleBundle };
