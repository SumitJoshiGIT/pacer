# packages/shared — domain context

Terms as the code in `src/ownership/fold-ownership.ts` defines them. Use these words, not synonyms.

| Term | Meaning here | Not |
| --- | --- | --- |
| **Share** | An author's fraction of one file's authorship, from `additions` in the `commit` stream. Sums to 1 per file. | Lines of code, commit count |
| **Knowledge island** | A file whose top owner's share is ≥ 0.95 (CodeScene's definition). | "Only one committer ever" |
| **Directory share** | Mean of an author's per-file share across every file beneath a directory — each file weighs the same. `"root"` holds files with no directory; `"."` is the whole project. | A byte- or line-weighted share |
| **Bus factor** | Fewest owners, largest share first, whose combined directory share reaches 0.5. | Count of distinct authors |
| **Churn** | `additions + deletions` summed over every recorded change to a file, with the same rename-carries / delete-resets rules as ownership. | Net size change |
| **Impact window** | `?window=` on the impact endpoint: `30d`, `90d`, `365d`, `all`. Limits which diffs are summed; the owner counts behind `hotspotProximity` still come from all history. Undated rows fall outside any finite window. | A filter on ownership |
| **Current paths** | The file set folded from the `sync` stream. Every fold reports only these; a current file with no `commit` rows simply has no entry. | Paths the commit stream has seen |

Decisions worth knowing: scores are never sorted by value (NFR-4.1); `reviewEngagement` stays `null` until FR-5.1's review volume is folded in, never a fake 0.
