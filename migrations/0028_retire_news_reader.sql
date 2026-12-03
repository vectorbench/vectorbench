-- The news reader (/xnews, scripts/news.mjs) and the weekly draft script are
-- retired: Grok Bot (worker/bot.js) finds and writes every post for @VectorBench
-- on its own. Their drafts still waiting are dismissed, and the reader's run
-- state goes. Sent posts stay as history.
UPDATE x_posts SET status = 'dismissed', error = 'Retired with the news reader (3 Dec 2026).', updated_at = '2026-12-03T00:00:00.000Z'
WHERE author IS NULL AND status IN ('draft', 'failed');

DELETE FROM meta WHERE key = 'news_run';

-- The standings as the weekly script saved them on 30 Nov, so Grok Bot's
-- `standings` compare_days has a week to compare with from the start. The
-- cron adds one a day from here (meta 'board:<day>').
INSERT OR IGNORE INTO meta (key, value) VALUES ('board:2026-11-30', '{"votes":5263,"round":"","models":[{"id":"gpt-6.2-astra","rating":1336.4,"low":1291.2,"high":1389.9,"rank":1,"votes":372,"provisional":false},{"id":"gemini-4-neon","rating":1274.8,"low":1220.8,"high":1331.1,"rank":1,"votes":216,"provisional":false},{"id":"gpt-6.2-sol","rating":1216.5,"low":1177.8,"high":1257.9,"rank":2,"votes":382,"provisional":false},{"id":"gemini-4-carbon","rating":1196.3,"low":1166.1,"high":1228.4,"rank":2,"votes":1063,"provisional":false},{"id":"claude-fable-5-2","rating":1170.6,"low":1140.1,"high":1202.9,"rank":3,"votes":1061,"provisional":false},{"id":"claude-sonnet-5-5","rating":1140.8,"low":1110.3,"high":1172.7,"rank":4,"votes":927,"provisional":false},{"id":"gemini-4-hydrogen","rating":1094.1,"low":1063.7,"high":1126.5,"rank":6,"votes":914,"provisional":false},{"id":"claude-opus-5-5","rating":1065.2,"low":1034.9,"high":1095.4,"rank":7,"votes":1011,"provisional":false},{"id":"gpt-6-astra","rating":1057.3,"low":1026.9,"high":1088.4,"rank":7,"votes":1062,"provisional":false},{"id":"gpt-6.1-sol","rating":1015,"low":983.1,"high":1045.1,"rank":8,"votes":1052,"provisional":false},{"id":"claude-haiku-5-5","rating":876.6,"low":822.3,"high":924.3,"rank":11,"votes":230,"provisional":false},{"id":"gpt-6-luna","rating":609.4,"low":485.8,"high":833.2,"rank":null,"votes":6,"provisional":true}]}');
