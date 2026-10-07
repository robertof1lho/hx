client: requests time out after 5 s by default

A hung upstream kept workers blocked forever. Every client now gets
timeoutMs = 5000 unless the caller overrides it.
