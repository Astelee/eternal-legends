-- Open server/data/game.sqlite first; SQLite assigns that file the schema name main.
-- Then run this script to attach the other two databases in the same connection.
-- Paths target this checkout at E:/webroot_web and should be edited if it moves.

PRAGMA busy_timeout = 5000;
ATTACH DATABASE 'E:/webroot_web/server/data/main1.sqlite' AS main1;
ATTACH DATABASE 'E:/webroot_web/server/data/cross-server.sqlite' AS "cross-server";
