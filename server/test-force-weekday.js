'use strict';

const weekday = Number(process.env.WARTUNE_TEST_LOCAL_WEEKDAY);
if (Number.isInteger(weekday) && weekday >= 0 && weekday <= 6) {
  const nativeGetDay = Date.prototype.getDay;
  Date.prototype.getDay = function getConfiguredTestWeekday() {
    return Number.isInteger(weekday) ? weekday : nativeGetDay.call(this);
  };
}
