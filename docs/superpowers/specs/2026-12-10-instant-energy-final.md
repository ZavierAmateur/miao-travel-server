# Instant recovery with background confirmation

2026-12-10, latest explicit user choice: 到期立即放行：本地投影恢复，网络确认放到后台，不能影响到其他的. This supersedes the foreground-confirmation spec and closes the old product-rule question without another approval round.

The existing option was server-confirmed foreground recovery, which can hold a zero-energy entry for the GET's5000ms timeout. User selected immediate read-only projection instead. A shorter foreground deadline would still fail admission on a slow network and was not selected.

AssetsClient.current projects from the selected owner's valid raw assets and calibrated server clock: gain one per300000ms boundary, cap10, advance next boundary, and return a clone. Display/read does not persist projection or mutate raw assets. Admission uses that snapshot synchronously, never awaiting GET, retries,401 login, existing writes or network timeout.

Only successful local board readiness commits one optimistic debit and background POST. Existing opId, single-intent lock,3s write deadline,401 semantics,402/error preservation, read/write sequencing, account cache keys and cancellation stay intact. A pre-debit GET cannot overwrite the optimistic debit.

Homepage background confirmation observes raw due boundaries, shares one GET, attempts at most3 per projected recovery boundary, and retries failures after1s/2s. Failures or no response have no recovery status/toast, do not roll back projection and do not delay local entry. A new recovery boundary or explicit home/network refresh permits subsequent reconciliation. Successful responses continue correcting raw state. Background native GET retains5000ms transport abort solely for bounded network resource cleanup.

Preserve Connection:close, ServerClock, primary-key/cache work, coins stopped, gameplay and backend energy algorithm. Floor the calibrated timestamp to integer milliseconds before constructing persisted recovery timestamps. Unknown assets still cannot invent energy. No source deployment or DB reset; existing2-warm-instance006 remains unchanged. Weak-network phone card2 remains deferred, not waived; account card9 retains prior user acceptance but new package regression remains distinct.

Implementation files: AssetsClient.ts, RunEntry.ts, ResEnergyItemView.ts; tests InstantRecoveryAdmission, EnergyProjection, HomeEnergyRecovery, AssetsReadUI, plus actual compiled preview checker. No new dependencies or worktrees.

Review ruling: stale GET/POST/auth callbacks must pass current owner/generation, response validity and operation deadline before sampling shared server time; add callback-only acceptTime gate to transports without changing wire data. Three RED regressions pin this; final full suite is1703 passed/2 existing skips.
