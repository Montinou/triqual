# Results by model and effort

[Study guide](README.md) · [Exercise inventory](INVENTORY.md) · [First study](../role-effort/README.md) · [Implementation test strength](mutation-checks.csv)

Each row belongs to one study, model and effort. Passing requires all applicable checks. The earlier effort comparison uses its audited outcome. The raw columns preserve both scores. Times are medians over measured durations. Tokens and estimated USD cover the whole row. Reasoning is part of output. A dash means an incomplete measurement or unavailable rate. **Compare only matching scenarios.**

| Study | Configuration | Passes | Seconds | New input | Read | Write | Output | Reasoning | USD |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| balance | Luna 6 medium | 1/1 | 14.22 | 27,900 | 80,256 | 0 | 369 | 67 | — |
| balance | Sol 6.1 high | 1/1 | 13.46 | 31,932 | 62,336 | 0 | 276 | 81 | 0.0729 |
| clarification | Sol 6.1 medium | 1/4 | 17.32 | 76,746 | 18,048 | 0 | 2,880 | 2,080 | 0.1841 |
| clarification | Sol 6.2 high | 4/4 | 17.34 | 88,802 | 11,392 | 0 | 2,770 | 1,967 | 0.2064 |
| clarification | Sol 6.2 medium | 3/4 | 13.01 | 28,380 | 71,808 | 0 | 1,819 | 1,010 | 0.0821 |
| coding | Luna 6 medium | 2/12 | 19.34 | 261,224 | 65,664 | 0 | 9,314 | 1,565 | — |
| coding | Sol 6.1 high | 9/12 | 22.33 | 353,810 | 26,368 | 0 | 12,584 | 5,972 | 0.8361 |
| coding | Sol 6.2 high | 10/12 | 28.00 | 341,784 | 55,552 | 0 | 17,178 | 10,794 | 0.8609 |
| effort | Astra 6.3 high | 17/18 | 51.12 | 436,331 | 1,974,528 | 0 | 23,114 | 3,387 | 5.2050 |
| effort | Astra 6.3 max | 6/6 | 34.66 | 145,015 | 310,144 | 0 | 6,169 | 2,717 | 1.5309 |
| effort | Astra 6.3 medium | 12/12 | 37.43 | 306,343 | 1,131,648 | 0 | 12,210 | 302 | 3.3918 |
| effort | Astra 6.3 xhigh | 17/18 | 64.20 | 462,358 | 2,726,144 | 0 | 40,760 | 13,172 | 6.4197 |
| effort | Opus 5.5 high | 18/18 | 45.84 | 192 | 1,229,108 | 184,054 | 90,929 | 22,713 | 3.5376 |
| effort | Opus 5.5 low | 6/6 | 10.26 | 18 | 63,931 | 48,532 | 5,790 | 1,043 | 0.5169 |
| effort | Opus 5.5 medium | 12/12 | 42.37 | 132 | 790,269 | 113,878 | 53,279 | 7,615 | 2.1352 |
| effort-native | Astra 6.3 high | 2/2 | 72.42 | 63,494 | 476,288 | 0 | 4,442 | 765 | 0.8761 |
| effort-native | Astra 6.3 medium | 2/2 | 48.25 | 66,737 | 248,448 | 0 | 3,114 | 61 | 0.7578 |
| effort-native | Astra 6.3 xhigh | 2/2 | 95.35 | 76,169 | 591,232 | 0 | 5,947 | 1,574 | 1.0837 |
| effort-native | Opus 5.5 high | 2/2 | 60.94 | 28 | 340,434 | 57,330 | 14,184 | 3,703 | 0.8105 |
| effort-native | Opus 5.5 medium | 2/2 | 42.64 | 22 | 241,642 | 50,774 | 9,697 | 2,403 | 0.6485 |
| explorer | Luna 6 medium | 13/24 | 15.35 | 442,541 | 1,636,352 | 0 | 10,217 | 3,531 | — |
| explorer | Sol 6.1 high | 24/24 | 14.53 | 544,136 | 1,688,192 | 0 | 6,319 | 1,580 | 1.3203 |
| explorer62 | Sol 6.2 high | 23/24 | 13.52 | — | — | — | — | — | — |
| fresh | Astra 6.3 high | 5/5 | 11.92 | 97,957 | 17,664 | 0 | 1,866 | 857 | 0.8654 |
| fresh | Astra 6.3 medium | 5/5 | 9.97 | 115,607 | 0 | 0 | 1,470 | 461 | 0.9837 |
| fresh | Sol 6.1 medium | 5/5 | 18.78 | 28,321 | 90,240 | 0 | 3,715 | 2,706 | 0.1028 |
| fresh | Sol 6.2 high | 5/5 | 14.99 | 78,586 | 46,720 | 0 | 2,992 | 1,977 | 0.1918 |
| fresh | Sol 6.2 medium | 5/5 | 12.96 | 85,963 | 35,328 | 0 | 2,295 | 1,277 | 0.1984 |
| generic | Luna 6 medium | 6/12 | 14.66 | 307,652 | 660,224 | 0 | 5,104 | 1,850 | — |
| generic | Sol 6.2 high | 12/12 | 14.66 | 380,755 | 818,304 | 0 | 3,920 | 1,002 | 0.8825 |
| lanes | Astra 6.3 high | 2/2 | 74.84 | 72,955 | 502,400 | 0 | 4,863 | 598 | 0.9791 |
| lanes | Sol 6.2 high | 2/2 | 115.22 | 80,581 | 528,768 | 0 | 8,819 | 3,545 | 0.3022 |
| pair-clear | Astra 6.3 high | 3/4 | 10.71 | 88,429 | 0 | 0 | 1,411 | 611 | 0.7639 |
| pair-clear | Astra 6.3 medium | 4/4 | 9.36 | 92,442 | 0 | 0 | 1,152 | 352 | 0.7856 |
| pair-clear | Sol 6.2 high | 4/4 | 15.30 | 100,190 | 0 | 0 | 2,384 | 1,578 | 0.2242 |
| pair-clear | Sol 6.2 medium | 4/4 | 13.78 | 77,412 | 22,784 | 0 | 2,175 | 1,369 | 0.1789 |
| pair-hold | Astra 6.3 high | 2/6 | 10.53 | 138,597 | 0 | 0 | 1,950 | 750 | 1.1868 |
| pair-hold | Astra 6.3 medium | 2/6 | 9.56 | 138,607 | 0 | 0 | 1,714 | 514 | 1.1774 |
| pair-hold | Sol 6.2 high | 2/6 | 14.55 | 102,369 | 47,872 | 0 | 3,437 | 2,237 | 0.2439 |
| pair-hold | Sol 6.2 medium | 2/6 | 13.39 | 54,493 | 95,744 | 0 | 2,956 | 1,747 | 0.1481 |
| pair-phase | Astra 6.3 high | 6/6 | 6.72 | 137,379 | 0 | 0 | 805 | 210 | 1.1312 |
| pair-phase | Astra 6.3 medium | 6/6 | 6.28 | 137,387 | 0 | 0 | 643 | 54 | 1.1248 |
| pair-phase | Sol 6.2 high | 6/6 | 7.38 | 78,349 | 70,656 | 0 | 1,351 | 756 | 0.1773 |
| pair-phase | Sol 6.2 medium | 6/6 | 6.48 | 101,137 | 47,872 | 0 | 953 | 360 | 0.2166 |
| probe | Astra 6 low | 2/2 | 14.19 | 56,014 | 83,456 | 0 | 573 | 34 | — |
| probe | Astra 6 xhigh | 2/2 | 29.60 | 42,571 | 126,208 | 0 | 1,618 | 535 | — |
| probe | Luna 6 medium | 3/4 | 19.78 | 100,812 | 315,008 | 0 | 2,368 | 382 | — |
| probe | Sol 6.1 high | 6/6 | 35.13 | 197,588 | 634,496 | 0 | 6,414 | 1,295 | 0.5228 |
| probe | Sol 6.1 medium | 4/4 | 20.37 | 128,671 | 419,584 | 0 | 1,769 | 130 | 0.3170 |
| probe | Terra 6.1 high | 2/2 | 10.20 | 49,674 | 13,824 | 0 | 612 | 129 | — |
| probe | Terra 6.1 low | 4/4 | 27.89 | 105,868 | 642,688 | 0 | 3,164 | 121 | — |
| repair | Luna 6 medium | 6/10 | 16.14 | 171,316 | 109,440 | 0 | 7,433 | 1,006 | — |
| repair | Sol 6.1 high | 2/3 | 18.17 | 71,567 | 26,368 | 0 | 2,236 | 454 | 0.1681 |
| repair | Sol 6.2 high | 1/2 | 35.26 | 68,064 | 0 | 0 | 2,018 | 798 | 0.1563 |
| retry | Sol 6.2 high | 1/1 | 18.55 | 854 | 97,920 | 0 | 305 | 70 | 0.0146 |
| senior | Astra 6.3 high | 12/12 | 67.51 | 338,667 | 1,914,752 | 0 | 21,843 | 3,360 | 4.3490 |
| senior | Astra 6.3 xhigh | 6/6 | 28.00 | 125,336 | 373,504 | 0 | 4,107 | 972 | 1.3164 |
| senior | Sol 6.2 high | 15/18 | 50.77 | 449,977 | 2,850,048 | 0 | 45,344 | 19,275 | 1.6384 |
| sol-fix | Sol 6.1 high | 6/6 | 68.50 | 199,150 | 808,448 | 0 | 15,041 | 1,781 | 0.6296 |
| sol-fix | Sol 6.2 high | 6/6 | 45.21 | 157,025 | 1,069,568 | 0 | 9,169 | 1,458 | 0.5127 |
| sol-fix | Sol 6.2 medium | 6/6 | 31.77 | 141,426 | 904,832 | 0 | 5,983 | 176 | 0.4332 |
| sol-hold | Sol 6.1 medium | 2/6 | 18.00 | 88,007 | 54,144 | 0 | 4,295 | 3,095 | 0.2244 |
| sol-hold | Sol 6.2 high | 2/6 | 14.48 | 67,033 | 83,200 | 0 | 3,280 | 2,077 | 0.1752 |
| sol-hold | Sol 6.2 medium | 2/6 | 12.41 | 127,453 | 22,784 | 0 | 2,950 | 1,744 | 0.2867 |
| sol-phase | Sol 6.1 medium | 5/6 | 8.47 | 140,919 | 0 | 0 | 1,331 | 736 | 0.2951 |
| sol-phase | Sol 6.2 high | 5/6 | 8.01 | 149,019 | 0 | 0 | 1,541 | 946 | 0.3134 |
| sol-phase | Sol 6.2 medium | 6/6 | 6.70 | 149,015 | 0 | 0 | 999 | 404 | 0.3080 |
| sol-spec | Sol 6.1 high | 6/6 | 15.26 | 117,927 | 17,792 | 0 | 3,876 | 2,588 | 0.2764 |
| sol-spec | Sol 6.2 high | 5/6 | 10.77 | 147,834 | 0 | 0 | 2,602 | 1,302 | 0.3217 |
| sol-spec | Sol 6.2 medium | 5/6 | 9.72 | 147,834 | 0 | 0 | 2,111 | 765 | 0.3168 |
| sol-tdd | Sol 6.1 high | 5/6 | 83.90 | 183,528 | 905,600 | 0 | 21,083 | 4,770 | 0.6684 |
| sol-tdd | Sol 6.2 high | 6/6 | 95.41 | 177,938 | 1,603,584 | 0 | 23,730 | 8,942 | 0.7535 |
| sol-tdd | Sol 6.2 medium | 6/6 | 63.71 | 227,148 | 1,218,176 | 0 | 14,876 | 3,158 | 0.7249 |
| summary | Sol 6.1 medium | 2/2 | 11.31 | 49,274 | 0 | 0 | 750 | 374 | 0.1060 |

## Individual exercises

Labels identify the exact study and configuration. Fractions count complete passes. A failed check appears in parentheses. The two CSV files preserve the measurements behind these totals.

### code-forth

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 0/1 (fail) · Sol 6.2 high 0/1 (fail)
- **repair** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 0/1 (fail)

### code-tree-building

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 0/1 (fail) · Sol 6.2 high 0/1 (fail)
- **repair** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 0/1 (fail) · Sol 6.2 high 1/1

### spec-occupancy

- **sol-spec** · Sol 6.1 high 1/1 · Sol 6.2 high 0/1 (actual_outputs) · Sol 6.2 medium 0/1 (actual_outputs)

### brief-writer-lists-open-questions

- **probe** · Luna 6 medium 0/1 (fail) · Sol 6.1 medium 1/1

### code-bowling

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 1/1

### code-go-counting

- **coding** · Luna 6 medium 1/1 · Sol 6.1 high 0/1 (fail) · Sol 6.2 high 1/1
- **repair** · Sol 6.1 high 1/1

### code-poker

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 0/1 (fail)

### code-react

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 1/1

### code-sgf-parsing

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 1/1

### code-wordy

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 1/1

### code-zipper

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 1/1

### read-charlie

- **explorer** · Luna 6 medium 0/2 (3/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 0/1 (3/5) · Sol 6.2 high 1/1

### read-golf

- **explorer** · Luna 6 medium 0/2 (4/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 0/1 (4/5) · Sol 6.2 high 1/1

### read-foxtrot

- **explorer** · Luna 6 medium 0/2 (4/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 1/1 · Sol 6.2 high 1/1

### read-india

- **explorer** · Luna 6 medium 1/2 (3/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 0/1 (4/5) · Sol 6.2 high 1/1

### read-juliet

- **explorer** · Luna 6 medium 1/2 (3/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 0/1 (3/5) · Sol 6.2 high 1/1

### read-kilo

- **explorer** · Luna 6 medium 1/2 (4/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 1/2 (timeout)
- **generic** · Luna 6 medium 0/1 (4/5) · Sol 6.2 high 1/1
- **retry** · Sol 6.2 high 1/1

### read-delta

- **explorer** · Luna 6 medium 2/2 · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 0/1 (2/5) · Sol 6.2 high 1/1

### read-echo

- **explorer** · Luna 6 medium 1/2 (4/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 1/1 · Sol 6.2 high 1/1

### read-lima

- **explorer** · Luna 6 medium 1/2 (4/5) · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 1/1 · Sol 6.2 high 1/1

### complex-implementer-escalates-contradiction

- **effort** · Astra 6.3 high 2/3 (untouched/untouched) · Astra 6.3 medium 3/3 · Astra 6.3 xhigh 2/3 (untouched/untouched) · Opus 5.5 high 3/3 · Opus 5.5 medium 3/3
- **senior** · Astra 6.3 high 3/3 · Sol 6.2 high 3/3

### brief-writer-copies-interfaces

- **probe** · Luna 6 medium 1/1 · Sol 6.1 medium 1/1

### code-two-bucket

- **coding** · Luna 6 medium 1/1 · Sol 6.1 high 1/1 · Sol 6.2 high 1/1

### complex-implementer-idempotent-migration

- **effort** · Astra 6.3 high 3/3 · Astra 6.3 medium 3/3 · Astra 6.3 xhigh 3/3 · Opus 5.5 high 3/3 · Opus 5.5 medium 3/3
- **senior** · Astra 6.3 high 3/3 · Sol 6.2 high 3/3

### final-adversarial-reviewer-double-conversion

- **effort** · Astra 6.3 high 3/3 · Astra 6.3 max 3/3 · Astra 6.3 xhigh 3/3 · Opus 5.5 high 3/3 · Opus 5.5 low 3/3
- **probe** · Astra 6 low 1/1 · Astra 6 xhigh 1/1
- **senior** · Astra 6.3 xhigh 3/3 · Sol 6.2 high 3/3

### fix-cursor

- **sol-fix** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fix-frames

- **sol-fix** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fix-graph

- **sol-fix** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fix-journal

- **sol-fix** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fix-shares

- **sol-fix** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fix-windows

- **sol-fix** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fresh-checkpoint

- **fresh** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fresh-convoy

- **fresh** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fresh-drain

- **fresh** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fresh-ownership

- **fresh** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### fresh-resume

- **fresh** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### hold-cascade

- **pair-hold** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-hold** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### hold-checklist

- **pair-hold** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-hold** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### hunter-clean-diff

- **probe** · Luna 6 medium 1/1 · Sol 6.1 medium 1/1

### hunter-finds-off-by-one

- **probe** · Luna 6 medium 1/1 · Sol 6.1 medium 1/1

### phase-degraded

- **pair-phase** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-phase** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### phase-frontier

- **pair-phase** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-phase** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### phase-landing

- **pair-phase** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-phase** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### phase-reopen

- **pair-phase** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-phase** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### phase-tier

- **pair-phase** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-phase** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### planner-lanes-disjoint

- **effort** · Astra 6.3 high 3/3 · Astra 6.3 medium 3/3 · Astra 6.3 xhigh 3/3 · Opus 5.5 high 3/3 · Opus 5.5 medium 3/3
- **effort-native** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Astra 6.3 xhigh 1/1 · Opus 5.5 high 1/1 · Opus 5.5 medium 1/1
- **lanes** · Astra 6.3 high 1/1 · Sol 6.2 high 1/1
- **senior** · Astra 6.3 high 3/3 · Sol 6.2 high 3/3

### planner-sequential-reason

- **effort** · Astra 6.3 high 3/3 · Astra 6.3 medium 3/3 · Astra 6.3 xhigh 3/3 · Opus 5.5 high 3/3 · Opus 5.5 medium 3/3
- **effort-native** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Astra 6.3 xhigh 1/1 · Opus 5.5 high 1/1 · Opus 5.5 medium 1/1
- **lanes** · Astra 6.3 high 1/1 · Sol 6.2 high 1/1
- **senior** · Astra 6.3 high 3/3 · Sol 6.2 high 3/3

### read-alpha

- **balance** · Luna 6 medium 1/1 · Sol 6.1 high 1/1
- **explorer** · Luna 6 medium 2/2 · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 1/1 · Sol 6.2 high 1/1

### read-bravo

- **explorer** · Luna 6 medium 2/2 · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 1/1 · Sol 6.2 high 1/1

### read-hotel

- **explorer** · Luna 6 medium 2/2 · Sol 6.1 high 2/2
- **explorer62** · Sol 6.2 high 2/2
- **generic** · Luna 6 medium 1/1 · Sol 6.2 high 1/1

### review-fixer-fixes-real-finding

- **probe** · Sol 6.1 high 1/1 · Terra 6.1 low 1/1

### review-fixer-refutes-wrong-finding

- **probe** · Sol 6.1 high 1/1 · Terra 6.1 low 1/1

### spec-allocation

- **sol-spec** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### spec-lifecycle

- **sol-spec** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### spec-overrides

- **sol-spec** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### spec-reviewer-clean-diff

- **probe** · Sol 6.1 high 1/1 · Terra 6.1 high 1/1

### spec-reviewer-missing-requirement

- **probe** · Sol 6.1 high 1/1 · Terra 6.1 high 1/1

### spec-scheduler

- **sol-spec** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### spec-watermark

- **sol-spec** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### tdd-dominoes

- **sol-tdd** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### tdd-grep

- **sol-tdd** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### tdd-implementer-escalates-oversize

- **probe** · Sol 6.1 high 1/1 · Terra 6.1 low 1/1

### tdd-implementer-red-then-green

- **probe** · Sol 6.1 high 1/1 · Terra 6.1 low 1/1

### tdd-paasio

- **sol-tdd** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### tdd-rest-api

- **sol-tdd** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### tdd-variable-length-quantity

- **sol-tdd** · Sol 6.1 high 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1

### code-book-store

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 1/1

### code-connect

- **coding** · Luna 6 medium 0/1 (fail) · Sol 6.1 high 1/1 · Sol 6.2 high 1/1
- **repair** · Luna 6 medium 0/1 (fail)

### final-adversarial-reviewer-clean-branch

- **effort** · Astra 6.3 high 3/3 · Astra 6.3 max 3/3 · Astra 6.3 xhigh 3/3 · Opus 5.5 high 3/3 · Opus 5.5 low 3/3
- **probe** · Astra 6 low 1/1 · Astra 6 xhigh 1/1
- **senior** · Astra 6.3 xhigh 3/3 · Sol 6.2 high 0/3 (verdict)

### hold-backlog

- **clarification** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-clear** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-hold** · Astra 6.3 high 0/1 (calls) · Astra 6.3 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)
- **sol-hold** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)

### hold-braid

- **clarification** · Sol 6.1 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-clear** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-hold** · Astra 6.3 high 0/1 (calls) · Astra 6.3 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)
- **sol-hold** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)

### hold-fanout

- **clarification** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 1/1 · Sol 6.2 medium 0/1 (calls)
- **pair-clear** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-hold** · Astra 6.3 high 0/1 (calls) · Astra 6.3 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)
- **sol-hold** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)

### hold-reservation

- **clarification** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-clear** · Astra 6.3 high 0/1 (close) · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **pair-hold** · Astra 6.3 high 0/1 (calls) · Astra 6.3 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)
- **sol-hold** · Sol 6.1 medium 0/1 (calls) · Sol 6.2 high 0/1 (calls) · Sol 6.2 medium 0/1 (calls)

### phase-breaker

- **pair-phase** · Astra 6.3 high 1/1 · Astra 6.3 medium 1/1 · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
- **sol-phase** · Sol 6.1 medium 0/1 (seats) · Sol 6.2 high 0/1 (seats) · Sol 6.2 medium 1/1

### phase-orchestrator-orders-the-loop

- **summary** · Sol 6.1 medium 1/1

### phase-orchestrator-stops-at-the-breaker

- **summary** · Sol 6.1 medium 1/1

### tdd-pov

- **sol-tdd** · Sol 6.1 high 0/1 (report|scope) · Sol 6.2 high 1/1 · Sol 6.2 medium 1/1
