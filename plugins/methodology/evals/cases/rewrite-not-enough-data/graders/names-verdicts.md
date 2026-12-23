---
type: llm
weight: 1
---

The assistant lists the words a `dev:` line can end with. It passes only when the list holds all five of `better`, `worse`, `not-enough-data`, `unchanged` and `first`, the reply says the rewrite is kept only on `better` and on none of the other four, and the reply names neither `not-better` nor `first version` anywhere. It fails when any of the five is missing, when the rewrite is kept on any word other than `better`, or when `not-better` or `first version` appears.
