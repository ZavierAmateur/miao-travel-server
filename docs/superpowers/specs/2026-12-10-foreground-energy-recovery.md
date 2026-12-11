# Foreground recovery and idle-first-request repair

The user's latest instruction explicitly replaces the 650e8e6 projection/admission rule: confirm natural recovery using a real foreground GET before adding usable energy or entering a zero-energy run. Keep normal optimistic run debit only after local readiness; coin writes remain off. Do not revert p_/i_ keys or overwrite starting uncommitted work.

Observed evidence: idle first GETs failed before gateway/application logging; native 15s timeout also reproduced before expiry. Active connections returned in 269/235ms but clock skew and fixed 5s retry still delayed recovery.

Implementation: derive recovery countdown from a calibrated server clock, conservative HTTP Date fallback and optional precise x-miao-server-time. No local recovery projection. At the due boundary issue one foreground GET, coalesce clicks, and only run a retained entry intent after a valid successful positive balance. No fixed 5s retry; a corrected boundary or bounded short retry handles early responses. Network failure retains last balance and releases entry lock. Account/sequence isolation remains.

Transport choice remains conditional on the physical-phone connection-reuse A/B experiment: fix connection lifecycle rather than warming/polling or merely shortening/lengthening timeout. Interface currently negotiates HTTP/1.1. No forced HTTP2 assumption.

Verification: RED/GREEN tests for zero until real response, skewed clocks, response-calibrated boundaries, double-click, failures and account change; full client/server regressions; actual compiled WeChat module checks; ordinary preview for user retest. No automatic backend deployment. Optional server time header may be prepared but Date fallback must work with deployed test-005.
