client: retry failed idempotent requests 3 times

Transient 503s from the gateway failed whole jobs. Clients now retry up
to 3 times by default.
