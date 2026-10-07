money: formatPrice takes the currency of the document

Euro and real orders were printed with a dollar sign. formatPrice now
takes the currency as a required second argument and throws when it is
missing. There is deliberately no default currency: a call site that
forgets to pass the document's currency must fail loudly instead of
printing dollars again.
