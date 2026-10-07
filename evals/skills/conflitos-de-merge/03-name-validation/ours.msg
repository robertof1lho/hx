user: reject empty names

Sign-up accepted an empty name and created accounts nobody could
mention. A stored name must never be empty: normalizeName throws
"name is required" instead of returning one.
