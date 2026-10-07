billing: due dates, and reject dates that do not exist

parseDate rolled "2026-02-30" over to March 2nd, so a mistyped issue
date silently produced a wrong due date. A day that does not exist in
the calendar is now a RangeError. Adds dueDate for invoices.
