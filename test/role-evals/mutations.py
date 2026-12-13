"""Local reference corrections and independent one-fault perturbations."""

from tdd import GOLD, SRC

REFERENCE = {k: dict(v) for k, v in GOLD.items()}
MUTANTS = {k: {} for k in REFERENCE}


def change(case, label, old, new):
    slug = "tdd-" + case
    src = SRC[slug]
    base = REFERENCE[slug][src]
    if base.count(old) != 1:
        raise ValueError((slug, old))
    changed = base.replace(old, new)
    if label is None:
        REFERENCE[slug][src] = changed
    else:
        MUTANTS[slug][label] = changed


change("pov", None, "stack = reordered.children", "stack = reordered.children.copy()")
change("pov", None, "stack = tree.children", "stack = tree.children.copy()")
change(
    "rest-api",
    None,
    "self.database = database or {'users': []}",
    "self.database = {'users': sorted((database or {'users': []})['users'], key=lambda u: u['name'])}",
)
change(
    "rest-api",
    None,
    "sum(owed_by.values()) - sum(owes.values())",
    "round(sum(owed_by.values()) - sum(owes.values()), 2)",
)
for field in ("lender['owed_by'][borrower_name]", "borrower['owes'][lender_name]"):
    change("rest-api", None, field + " += amount", field + " = round(" + field + " + amount, 2)")

change("pov", "lost-sibling", "tree.children.append(child.remove(node))", "continue")
change("pov", "missing-origin", "return path\n", "return path[1:]\n")
change(
    "pov",
    "wrong-destination-error",
    "ValueError('No path found')",
    "ValueError('Tree could not be reoriented')",
)

change("grep", "trim-whitespace", r'line.rstrip("\n")', "line.rstrip()")
change("grep", "filename-substring", "not in result.splitlines()", "not in result")
change("grep", "zero-index", "start=1", "start=0")

change("dominoes", "disconnected", " if len(used)==len(dominoes) else None", "")
change(
    "dominoes",
    "open-chain",
    "if any(len(es)%2 for es in d.values()):",
    "if sum(len(es)%2 for es in d.values())>2:",
)
change(
    "dominoes", "lost-duplicates", "    d={}", "    dominoes=list(dict.fromkeys(dominoes))\n    d={}"
)

vlq = "variable-length-quantity"
change(vlq, "low-six-bits", "byte_string = [number & SEVEN_BIT_MASK]", "byte_string = [number & 0x3f]")
change(vlq, "discard-partial", "        out=[]", "        self.buf=[]\n        out=[]")
change(vlq, "ignore-truncation", "raise ValueError('incomplete sequence')", "break")

change(
    "rest-api",
    "unsorted-add",
    "users.append(new_user)\n                    self.database['users'].sort(key=lambda u:u['name'])",
    "users.append(new_user)",
)
change("rest-api", "zero-debt", "if diff > 0:", "if diff >= 0:")
change("rest-api", "unsigned-balance", " - sum(owes.values())", " + sum(owes.values())")

change("paasio", "partial-send", "self._send_bytes += length", "self._send_bytes += len(data)")
change(
    "paasio",
    "failed-recv",
    "self._recv_ops += 1\n        data = self._socket.recv(bufsize, flags)",
    "data = self._socket.recv(bufsize, flags)\n        self._recv_ops += 1",
)
change(
    "paasio",
    "last-read-only",
    "data = super().read(size)\n        self._read_bytes += len(data)",
    "data = super().read(size)\n        self._read_bytes = len(data)",
)


# Documented reference sensitivity check. Apply to the reference and each fault.
def corrected(slug, text):
    if slug == "tdd-grep":
        text = text.replace("encoding='utf-8')", "encoding='utf-8', newline='')").replace(
            r'line.rstrip("\n")', r'line.rstrip("\r\n")'
        )
        text = text.replace(
            "def matches(line, pattern, flags):",
            'def matches(line, pattern, flags):\n    line=line.rstrip("\\r\\n")',
        )
        if "len(line.rstrip())" in text:
            text = text.replace(
                'line=line.rstrip("\\r\\n")',
                'line=line.rstrip() if "-x" in flags else line.rstrip("\\r\\n")',
            )
    if slug == "tdd-paasio":
        text = text.replace(
            "        length = super().write(b)",
            """        try:
            length = super().write(b)
        except BlockingIOError as exc:
            self._write_bytes += getattr(exc,'characters_written',0)
            raise""",
        )
    return text
