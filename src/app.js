// Entry for every page without the pulsar. Each page's <body> says which one
// it is; pages that are only words need nothing mounted.

import { mountArena } from './arena.js';
import { countView } from './hit.js';
import { mountLeaderboard } from './leaderboard.js';
import { mountPartners } from './partners.js';
import { mountPreview } from './preview.js';
import { mountSources } from './sources.js';
import { mountSponsors, retireSponsors } from './sponsors.js';
import { installTips } from './tip.js';

countView();
installTips();
retireSponsors();
({ sponsors: mountSponsors, labs: mountSponsors, arena: mountArena, leaderboard: mountLeaderboard, partners: mountPartners, sources: mountSources, preview: mountPreview })[document.body.dataset.page]?.();
