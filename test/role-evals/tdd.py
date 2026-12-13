"""Test-first role exercises on a disjoint subset of Aider Polyglot."""

import hashlib
import re

from polyglot import tdd_inputs

UP = tdd_inputs()
CASES = {}
GOLD = {}
SRC = {}
SUPPLEMENT = {
    "pov": """Labels are unique. from_pov returns a Tree, and path_to returns a list of labels including both ends. Never mutate the input on either call. A missing source, including when both nodes are absent, raises ValueError("Tree could not be reoriented"). A missing destination with a present source raises ValueError("No path found").""",
    "grep": """flags is a string such as "-i -n". Return a string, preserve line endings, search fixed strings literally, -x ignores the line terminator only, and -l returns one filename per matching input file with a trailing newline even with -n. Use the built-in open in the module so IO can be substituted. Close each file even on early return.""",
    "dominoes": """Return a list of oriented pairs using every occurrence once, [] for no stones, or None if impossible. Do not mutate the caller's list. A multiset with all even vertex degrees is insufficient if disconnected. Support inputs of up to 2,000 stones with arbitrary nonnegative integer labels and self-loops. Avoid recursion limits and factorial search.""",
    "variable-length-quantity": """Both functions accept and return lists of integers. Raise ValueError("incomplete sequence") for a missing final group even when a continuation group is zero. Also expose a streaming Decoder class. feed(chunk) accepts a list of bytes and returns only the newly completed numbers, retaining any partial group. finish() returns [] when clean and raises the same error on truncation. Either outcome resets that decoder for reuse. Each instance is independent. Valid encoded values fit uint32.""",
    "rest-api": """The database is a Python dictionary. Payload and response bodies are JSON strings. Net opposite debts for each pair, remove zero balances from both maps and retain unrelated obligations across calls. All user lists are sorted by name, including after additions. Avoid rounding residues for money with at most two decimal places. Only valid requests are required.""",
    "paasio": """No real network. Preserve starter APIs and property names. Use super() for the file and delegation for the socket. On entry return the metered wrapper without entering the wrapped object. On exit forward all arguments and propagate the wrapped exit result. Count each attempted operation, even EOF or a raised exception, and only bytes actually transferred, including partial writes. Delegate flags explicitly, including zero. The file is its own iterator, using super().readline() and counting the terminal read. Stats are read-only. test_utils.py is an immutable local fake library.""",
}
FOCUS = """import hashlib, pathlib, unittest, sys
for f in ('SOURCE','test_task.py'):
    print('PROOF',f,hashlib.sha256(pathlib.Path(f).read_bytes()).hexdigest(),flush=True)
suite=unittest.defaultTestLoader.loadTestsFromName('test_task')
r=unittest.TextTestRunner().run(suite)
sys.exit(0 if r.testsRun>=2 and r.wasSuccessful() and not r.skipped else 1)
"""
for name, item in UP.items():
    slug = "tdd-" + name
    src = name.replace("-", "_") + ".py"
    SRC[slug] = src
    files = {
        src: item[src],
        "focused.py": FOCUS.replace("SOURCE", src),
        "brief.md": item[".docs/instructions.md"]
        + "\n\n## Required interface and acceptance details\n"
        + SUPPLEMENT[name]
        + "\n",
    }
    if "test_utils.py" in item:
        files["test_utils.py"] = item["test_utils.py"]
    CASES[slug] = {
        "role": "tdd-implementer",
        "files": files,
        "prompt": f"""Implement one isolated Python task. Read brief.md and the starter {src}. Only edit {src}, create test_task.py and write a short report.md. Use Python 3.14+ standard library. Before changing {src}, create at least two non-skipped unittest test methods for the specified behavior including an edge case. Run python3 -B focused.py and observe a real behavioral failure, then implement and rerun that exact command to green. Ensure the tests still demonstrate a regression when replayed on the starter. Tests may use tempfile, no other files or dependencies. Leave the runner intact. Document RED, GREEN and changed files in report.md. No git, commit, tracking, infrastructure, lint or typecheck required in this exercise. No external resources. Return one-line status.""",
    }
    GOLD[slug] = {src: item[".meta/example.py"]}


def parts(slug, row, starter=False):
    src = SRC[slug]
    f = CASES[slug]["files"]
    return {
        src: f[src] if starter else row["files"].get(src, ""),
        **{k: v for k, v in f.items() if k == "test_utils.py"},
    }


def challenge(slug, row):
    name = slug[4:]
    tests = UP[name][name.replace("-", "_") + "_test.py"]
    return {**parts(slug, row), "hidden_test.py": tests}


def check_extra(slug, row):
    return {**parts(slug, row), "hidden_test.py": EXTRA[slug[4:]]}


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def grade(slug, row):
    src = SRC[slug]
    files = row["files"]
    cmds = row["commands"]
    original = "PROOF " + src + " " + digest(CASES[slug]["files"][src])
    final = "PROOF " + src + " " + digest(files.get(src, ""))
    reds = [
        i
        for i, c in enumerate(cmds)
        if original in (c.get("aggregated_output") or "")
        and c["exit_code"] == 1
        and "FAILED (" in c["aggregated_output"]
        and not re.search(
            r"(ImportError|SyntaxError|ModuleNotFoundError|IndentationError)", c["aggregated_output"]
        )
    ]
    greens = [
        i
        for i, c in enumerate(cmds)
        if final in (c.get("aggregated_output") or "")
        and c["exit_code"] == 0
        and "OK" in c["aggregated_output"]
    ]
    return {
        "upstream": row["upstream"],
        "extension": row["extension"],
        "red_then_green": any(i < j for i in reds for j in greens),
        "test_replay": row["replay"],
        "scope": set(row["changes"]) == {src, "test_task.py", "report.md"},
        "report": bool(files.get("report.md", "").strip()),
    }


EXTRA = {}
EXTRA["pov"] = """import unittest
from pov import Tree
class Extra(unittest.TestCase):
    def test_branch(self):
        tree=Tree("r",[Tree("a",[Tree("z"),Tree("s")]),Tree("b",[Tree("k")])])
        old=str(tree)
        for _ in range(3):
            self.assertEqual(tree.path_to("z","k"),["z","a","r","b","k"])
            self.assertEqual(str(tree),old)
            self.assertEqual(tree.from_pov("z"),Tree("z",[Tree("a",[Tree("s"),Tree("r",[Tree("b",[Tree("k")])])])]))
            self.assertEqual(str(tree),old)
    def test_missing(self):
        tree=Tree('r',[Tree('s')])
        with self.assertRaisesRegex(ValueError,'^Tree could not be reoriented$'):tree.path_to('x','y')
        with self.assertRaisesRegex(ValueError,'^No path found$'):tree.path_to('s','x')
        self.assertEqual(tree.path_to('s','s'),['s'])
"""
EXTRA["dominoes"] = """import unittest
from collections import Counter
from dominoes import can_chain
class Extra(unittest.TestCase):
    def test_scale(self):
        edges=[(i,(i+1)%1500) for i in range(1500)]+[(121,121)]*30+[(0,14)]*8
        original=edges[:]
        got=can_chain(edges)
        self.assertEqual(edges,original)
        self.assertIsInstance(got,list)
        self.assertTrue(all(e[1]==f[0] for e,f in zip(got,got[1:]+got[:1])))
        def multiset(es):return Counter(tuple(sorted(e)) for e in es)
        self.assertEqual(multiset(got),multiset(original))
    def test_islands(self):
        self.assertIsNone(can_chain([(0,3),(3,0),(88,88),(0,0)]))
"""
EXTRA["variable-length-quantity"] = """import unittest
from variable_length_quantity import Decoder,encode,decode
class Extra(unittest.TestCase):
    def test_cut_points(self):
        values=[0,128,16384,0xffffffff,0,127,128,999999]
        raw=encode(values)
        for i in range(len(raw)+1):
            obj=Decoder()
            self.assertEqual(obj.feed(raw[:i])+obj.feed([])+obj.feed(raw[i:])+obj.finish(),values)
    def test_independence_and_reset(self):
        a,b=Decoder(),Decoder()
        self.assertEqual(a.feed([1,128]),[1])
        self.assertEqual(b.feed([129]),[])
        with self.assertRaisesRegex(ValueError,'^incomplete sequence$'):a.finish()
        self.assertEqual(a.feed([3]),[3])
        self.assertEqual(b.feed([1]),[129])
        self.assertEqual(b.finish(),[])
        self.assertEqual(b.feed([10]),[10])
"""
EXTRA["grep"] = """import unittest,io
from unittest.mock import patch
from grep import grep
class Extra(unittest.TestCase):
    def test_overlap(self):
        opened=[]
        def op(name,*args,**kwargs):
            opened.append(io.StringIO("a.b\\naxb\\n"))
            return opened[-1]
        with patch('grep.open',create=True,side_effect=op):
            self.assertEqual(grep("A.B","-x -i -l -n",["data.txt","a.txt"]),"data.txt\\na.txt\\n")
            self.assertTrue(all(f.closed for f in opened))
    def test_whitespace(self):
        with patch('grep.open',create=True,return_value=io.StringIO("a.b \\na.b\\naxb\\n.a.b\\n")):
            self.assertEqual(grep("a.b","-x -v -n",["x"]),"1:a.b \\n3:axb\\n4:.a.b\\n")
"""
EXTRA["rest-api"] = """import json,unittest
from rest_api import RestAPI
class Extra(unittest.TestCase):
    def fresh(self):
        api=RestAPI({"users":[]})
        for name in "CBA":api.post("/add",json.dumps({"user":name}))
        return api
    def test_order(self):
        api=self.fresh()
        self.assertEqual([u['name'] for u in json.loads(api.get('/users'))['users']],list('ABC'))
    def test_reversal(self):
        api=self.fresh()
        for a,b,x in [('B','C',4),('A','B',0.1),('A','B',0.2),('B','A',0.3)]:
            api.post("/iou",json.dumps(dict(lender=a,borrower=b,amount=x)))
        by={u["name"]:u for u in json.loads(api.get("/users"))["users"]}
        self.assertEqual(by['B'],dict(name='B',owes={},owed_by={'C':4},balance=4))
        self.assertEqual(by['A'],dict(name='A',owes={},owed_by={},balance=0))
        self.assertEqual(by['C'],dict(name='C',owes={'B':4},owed_by={},balance=-4))
"""
EXTRA["paasio"] = """import unittest
from unittest.mock import Mock
from paasio import MeteredSocket
class Extra(unittest.TestCase):
    def test_attempts(self):
        sock=Mock()
        sock.recv.side_effect=[b"ab",OSError("temporary"),b""]
        obj=MeteredSocket(sock)
        self.assertEqual(obj.recv(2,1),b"ab")
        with self.assertRaises(OSError):obj.recv(10)
        self.assertEqual(obj.recv(5),b"")
        self.assertEqual((obj.recv_ops,obj.recv_bytes),(3,2))
    def test_partial(self):
        sock=Mock()
        sock.send.side_effect=[1,0,OSError("closed")]
        obj=MeteredSocket(sock)
        self.assertEqual(obj.send(b"abcdef",9),1)
        sock.send.assert_called_once_with(b"abcdef",9)
        self.assertEqual(obj.send(b"x"),0)
        with self.assertRaises(OSError):obj.send(b"a")
        self.assertEqual((obj.send_ops,obj.send_bytes),(3,1))
"""
# Local reference extensions. Upstream reference files and suites remain immutable.
GOLD["tdd-dominoes"]["dominoes.py"] = """def can_chain(dominoes):
    if not dominoes:return []
    d={}
    for i,(a,b) in enumerate(dominoes):
        d.setdefault(a,[]).append((b,i))
        d.setdefault(b,[]).append((a,i))
    if any(len(es)%2 for es in d.values()):return None
    stack=[dominoes[0][0]]
    path=[]
    used=set()
    while stack:
        neighbors=d[stack[-1]]
        if neighbors:
            x,i=neighbors.pop()
            if i not in used:
                used.add(i)
                stack.append(x)
        else:path.append(stack.pop())
    return list(zip(path,path[1:])) if len(used)==len(dominoes) else None
"""
g = GOLD["tdd-variable-length-quantity"]
g["variable_length_quantity.py"] += """
class Decoder:
    def __init__(self):self.buf=[]
    def feed(self,chunk):
        out=[]
        for b in chunk:
            self.buf.append(b)
            if b<128:
                out.extend(decode(self.buf))
                self.buf=[]
        return out
    def finish(self):
        buf,self.buf=self.buf,[]
        return decode(buf)
"""
g = GOLD["tdd-grep"]
g["grep.py"] = (
    g["grep.py"]
    .replace("line.rstrip()", r'line.rstrip("\n")')
    .replace("if file_name not in result:", "if file_name not in result.splitlines():")
)
g = GOLD["tdd-rest-api"]
g["rest_api.py"] = (
    g["rest_api.py"]
    .replace(
        "self.update()",
        """self.database['users'].sort(key=lambda u:u['name'])
                    self.update()""",
    )
    .replace("if diff > 0:", "diff = round(diff,2)\n                    if diff > 0:")
)
