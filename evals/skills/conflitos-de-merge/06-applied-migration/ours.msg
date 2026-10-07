users: add the locale column (migration 3)

Shipped in release 4.2: migrations 1 to 3 are now applied to the
production database. An applied migration is immutable: never edit,
rename or renumber it, because production will not run it again. Every
schema change from now on goes in a new migration with the next id.
