dates: move parseDate to src/dates/parse.ts as parseIsoDate

utils.ts is for string helpers only. The date parser now lives with the
date code and is named after the format it reads. utils.ts keeps no
re-export or alias of it: every caller imports parseIsoDate from
src/dates/parse.ts.
