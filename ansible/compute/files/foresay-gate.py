#!/usr/bin/env python3
"""What another computer may do as foresay on this server: hand in a pass, ask after it and fetch what it found. sshd runs this for the keys of `foresay_submitters` whatever they ask for (compute-server.yml), and it gives no shell.

    submit <name> <commit> --full <why> [--also <set>] | --only <pages> --before <name>, then [--first <why>]
                        --first puts the pass's copies ahead of what waits, and stops nothing that runs (foresay_turns.py, A11-1295). A full pass is first without it, and a repeat of the
                        same commit and pages is last
                        --also reads one set of saved pages beside the others of a full pass, such as wide-set-1. dev_loop.sh knows the sets and refuses another
    status [<name>]     of a pass under way also its order, the copies that run and wait, and when it should end
    log <name>
    fetch <name>        a .tar.gz of what the pass found
    keep <name> <why>   the pass is left whole, whatever its age (foresay_tidy.py, A11-1239)
    release <name>      takes that back
    recording <name> <page> [<browser version>] [--large]
                        a .tar.gz of one page's recording and records, of a finished pass; over 256 MiB only with --large
    figures             this server's processor, memory, disk and heat, and how many passes run and wait: numbers only, and nothing changes (A11-1261)

The commit is one of a branch of Foresay's own repository. GitHub hands out a commit of anybody's fork by its number alone, so the number is looked for in the branches."""
import gzip, inspect, io, json, os, re, shlex, shutil, subprocess, sys, tarfile, time, urllib.parse

sys.dont_write_bytecode = True      # the modules beside it are read where they lie
import foresay_tidy, foresay_turns
from foresay_tidy import HOME, LOOP, OUT, RUNS

WALK_STARTS = os.path.join(LOOP, 'cache/earlier-probes')
BUILT = ('bundle', 'pack', 'mirror', 'projects', 'cache', 'batches')      # what a pass makes in its home for itself alone; `readings` stays, for a later --before
NAME, COMMIT, PAGES = re.compile(r'[a-z0-9][a-z0-9-]{0,39}'), re.compile(r'[0-9a-f]{40}'), re.compile(r'\d{5}(,\d{5})*|worst:\d{1,3}')
WAIT = '14400'      # seconds a pass waits for the one before it
STARTS_WITHIN = 60      # seconds from a pass's record to its unit: one with no end and no unit after that is gone
COPY_LIMIT_MIB = '3072'      # what the kernel holds each copy to here: the largest page came to 2374 of the usual 2304, and 24 copies at this limit fit in the server's memory
PAGE, VERSION = re.compile(r'[0-9]{5}'), re.compile(r'[0-9]+(\.[0-9]+){3}')
# What `recording` sends without --large. A whole pass is 12 GB over 129 pages in two browser versions, so one page in both is about 95 MiB.
RECORDING_LIMIT = 256 * 1024 * 1024
# What of a batch `recording` sends. The archive is these names and no other, so that a saved page that lies beside them never leaves.
OF_A_BATCH = re.compile(r'recording-.*\.jsonl\.gz|records-.*\.json|report\.json|run\.json')
LOOK_EVERY = float(os.environ.get('FORESAY_GATE_LOOK_EVERY', 10))      # seconds between two looks at the pass another waits for


def refuse(why): sys.exit(f'foresay-gate: {why}')


def named(name):
    if not NAME.fullmatch(name): refuse(f'{name!r} is no name of a pass: small letters, digits and hyphens, 40 at most')
    return name


def of_pass(name):
    if not os.path.isdir(os.path.join(RUNS, named(name))): refuse(f'there is no pass {name}')
    return name


def git(*words): return subprocess.run(['git', '-C', os.path.join(HOME, 'repo'), *words], check=True, capture_output=True, text=True).stdout


def refuse_removed(name):
    day = foresay_tidy.removed_on(name)
    if day: refuse(f'the pass {name}: its readings were removed on {day}')


def is_full(asked):
    """`--full <why>`, alone or with `--also <set>`. The set is held to the words of a name: dev_loop.sh hands it to its shell unquoted."""
    if asked[:1] != ('--full',): return False
    return len(asked) == 2 or (len(asked) == 4 and asked[2] == '--also' and NAME.fullmatch(asked[3]) is not None)


def one_line(words, form):
    reason = ' '.join(words)
    if not reason.strip() or len(reason) > 200 or not reason.isprintable(): refuse(f'say {form}: one line, 200 characters at most')
    return reason


def open_passes():
    try: names = os.listdir(RUNS)
    except FileNotFoundError: return []
    return [name for name in sorted(names) if NAME.fullmatch(name) and os.path.isdir(os.path.join(RUNS, name)) and not os.path.exists(os.path.join(RUNS, name, 'ended'))]


def units_at_work(names):
    """Those of the passes whose unit is active, or None where systemd does not say."""
    if not names: return []
    try:
        asked = subprocess.run(['systemctl', '--user', 'is-active', *(f'foresay-pass-{name}' for name in names)], capture_output=True, text=True, timeout=5,
                               check=False, env={**os.environ, 'XDG_RUNTIME_DIR': f'/run/user/{os.getuid()}'})
    except (OSError, subprocess.SubprocessError): return None
    states = asked.stdout.split()
    return [name for name, state_of_unit in zip(names, states) if state_of_unit == 'active'] if len(states) == len(names) else None


def repeated_by(commit, pages):
    """The pass that a pass of this commit and these pages repeats: one under way or ended well, whose readings are there."""
    for each in sorted(os.listdir(RUNS)):
        found = foresay_turns.recorded(os.path.join(RUNS, each))
        if not found or (found['commit'], found['pages']) != (commit, pages) or foresay_tidy.removed_on(each): continue
        ended = line_of(each, 'ended')
        if ended == '0': return each
        if ended is None and (time.time() - os.path.getmtime(os.path.join(RUNS, each, foresay_turns.RECORD)) < STARTS_WITHIN or units_at_work([each]) != []): return each
    return None


def submit(name, commit, *asked):
    named(name)
    if not COMMIT.fullmatch(commit): refuse('the commit is given in full, 40 characters')
    first, before = None, None
    if len(asked) >= 2 and asked[-2] == '--first': first, asked = one_line(asked[-1:], '--first <why>'), asked[:-2]
    if len(asked) == 4 and asked[0] == '--only' and PAGES.fullmatch(asked[1]) and asked[2] == '--before':
        before = of_pass(asked[3])
        refuse_removed(before)
        pages = foresay_turns.pages_of(asked, before)
        asked = (*asked[:3], os.path.join(OUT, before))
    elif not is_full(asked): refuse('say --full <why> [--also <set>], or --only <pages> --before <name>, then [--first <why>]')
    else: pages = foresay_turns.pages_of(asked)
    git('fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*')
    try: held = git('branch', '-r', '--contains', commit)
    except subprocess.CalledProcessError: held = ''
    if not held.strip(): refuse(f'{commit} is in no branch of the repository')
    folder = os.path.join(RUNS, name)
    # With the removal held off: it either sees what this pass is compared with, or has marked it already. The order is chosen under the same lock, so that of two of the same pages one is the repeat.
    with foresay_tidy.locked(foresay_tidy.NAMES):
        if before: refuse_removed(before)
        repeated = repeated_by(commit, pages) if os.path.isdir(RUNS) else None
        try: os.makedirs(folder)
        except FileExistsError: refuse(f'there is a pass {name} already')
        order, because = foresay_turns.order_for(pages, first, repeated)
        foresay_turns.record(folder, commit, pages, order, because)
        if before:
            with open(os.path.join(folder, 'before'), 'w', encoding='utf-8') as f: f.write(f'{before}\n')
    git('worktree', 'add', '-q', '--detach', os.path.join(folder, 'repo'), commit)
    # AE_PAGE_CLOCK: a page's own clock is held, so what it says does not hang on how busy this server is. A commit from before A11-1201 does not know it.
    subprocess.run(['systemd-run', '--user', '--quiet', '--collect', f'--unit=foresay-pass-{name}', f'--setenv=FORESAY_REPO={folder}/repo', f'--setenv=DEV_LOOP_HOME={LOOP}-{name}', f'--setenv=COPY_LIMIT_MIB={COPY_LIMIT_MIB}', '--setenv=AE_PAGE_CLOCK=1', f'--setenv=FORESAY_COPY_ORDER={order}', f'--setenv=FORESAY_PASS={name}', '--',
                    sys.executable, os.path.abspath(__file__), 'read', name, os.path.join(OUT, name), *asked, '--pass', name, '--primary-only', '--record', '--wait', WAIT], check=True, env={**os.environ, 'XDG_RUNTIME_DIR': f'/run/user/{os.getuid()}'})
    print(json.dumps(state(name)))


def read(name, *words):
    """The pass itself, in its own unit. Its end is its own process's to write: systemd forgets a unit that has ended."""
    folder, home = os.path.join(RUNS, name), f'{LOOP}-{name}'
    with open(os.path.join(folder, 'log'), 'w', encoding='utf-8') as told:
        before = os.path.basename(words[words.index('--before') + 1]) if '--before' in words else None
        if before and not has_ended(before):
            print(f'foresay-gate: the pass {before}, which this one is compared with, is gone without an end', file=told)
            ended = 1
        else:
            for each in (WALK_STARTS, os.path.join(home, 'cache')): os.makedirs(each, exist_ok=True)
            os.symlink(WALK_STARTS, os.path.join(home, 'cache/earlier-probes'))
            ended = subprocess.run(['foresay-loop', *words], stdout=told, stderr=told).returncode
            if ended == foresay_tidy.NOT_BEGUN and (why := foresay_tidy.too_full()):      # foresay-loop began nothing; `status` says why
                with open(os.path.join(folder, 'why'), 'w', encoding='utf-8') as f: f.write(f'not begun: {why}\n')
            for each in BUILT: shutil.rmtree(os.path.join(home, each), ignore_errors=True)      # a link in it goes, and not what it points to
    with open(os.path.join(folder, 'ended'), 'w', encoding='utf-8') as f: f.write(f'{ended}\n')


def has_ended(name):
    """Waits for a pass's end. False where its unit is gone and wrote none. Passes are read side by side, so the one named by --before may still be under way."""
    while True:
        at_work = subprocess.run(['systemctl', '--user', 'is-active', '--quiet', f'foresay-pass-{name}']).returncode == 0      # asked first: a pass that ends in between has written its end
        if os.path.exists(os.path.join(RUNS, name, 'ended')): return True
        if not at_work: return False
        time.sleep(LOOK_EVERY)


def line_of(name, file):
    try:
        with open(os.path.join(RUNS, name, file), encoding='utf-8') as f: return f.read().strip()
    except FileNotFoundError: return None


def state(name):
    ended = line_of(name, 'ended')
    found = {'pass': name, 'state': 'under way'} if ended is None else {'pass': name, 'state': 'done' if ended == '0' else 'failed', 'exit': int(ended)}
    more = {'why': line_of(name, 'why'), 'keep': foresay_tidy.mark_of(name), 'readingsRemoved': foresay_tidy.removed_on(name)}
    return {**found, **{key: value for key, value in more.items() if value is not None}}


def turns(started_by_hand):
    """What `status` adds to the passes under way: their order, copies and expected end. `started_by_hand` are those the gate did not hand in (foresay_turns.by_hand)."""
    open_ones = open_passes()
    at_work = units_at_work(open_ones)
    passes = []
    for name in open_ones:
        before = line_of(name, 'before')
        passes.append({'name': name, 'record': foresay_turns.recorded(os.path.join(RUNS, name)), 'loopHome': f'{LOOP}-{name}', 'atWork': at_work is None or name in at_work,
                       'waitsFor': before if before in open_ones else None,
                       'begun': any(os.path.isdir(os.path.join(OUT, folder)) for folder in (f'{name}.unfinished', name))})      # foresay-loop makes it once the pass has its turn
    return foresay_turns.shown(passes + started_by_hand, HOME, time.time())


def status(name=None):
    asked = [of_pass(name)] if name else sorted(os.listdir(RUNS)) if os.path.isdir(RUNS) else []
    states = [state(each) for each in asked]
    started_by_hand = foresay_turns.by_hand(HOME, foresay_tidy.PROC)
    if not name: states += [{'pass': each['name'], 'state': 'under way', 'startedByHand': each['out']} for each in started_by_hand]
    more = turns(started_by_hand) if any(each['state'] == 'under way' for each in states) else {}
    for each in states: print(json.dumps({**each, **(more.get(each['pass'], {}) if each['state'] == 'under way' else {})}))
    full = None if name else foresay_tidy.too_full()
    if full: print(json.dumps({'disk': full}))


def keep(name, *why):
    reason = one_line(why, 'keep <name> <why>')
    with open(os.path.join(RUNS, of_pass(name), foresay_tidy.KEEP), 'w', encoding='utf-8') as f: f.write(f'{reason}\n')
    print(json.dumps(state(name)))


def release(name):
    """Takes back what `keep` asked; a `keep` written by hand into another folder of the pass stays."""
    try: os.remove(os.path.join(RUNS, of_pass(name), foresay_tidy.KEEP))
    except FileNotFoundError: refuse(f'the pass {name} was not asked to be kept')
    print(json.dumps(state(name)))


def log(name):
    try: os.execvp('tail', ['tail', '-n', '200', os.path.join(RUNS, of_pass(name), 'log')])
    except OSError as error: refuse(str(error))


def fetch(name):
    found = [folder for folder in (of_pass(name), f'{name}.unfinished') if os.path.isdir(os.path.join(OUT, folder))]
    if not found: refuse(f'the pass {name} has found nothing yet')
    sys.stdout.flush()
    os.execvp('tar', ['tar', '-czf', '-', '-C', OUT, *found])


def readings_of(name):
    """The folder of a pass's recordings: in the home of its own, or in the shared one, where the passes of before each had theirs are."""
    for home in (f'{LOOP}-{name}', LOOP):
        below = ('readings', f'pass-{name}')
        folder = os.path.join(home, *below)
        # Not a link, nor under one: what `kept` allows is measured from this folder, so it has to be the pass's own.
        if os.path.realpath(folder) == os.path.join(os.path.realpath(home), *below) and kept(folder, 'recordings.json'): return folder
    refuse(f'the pass {name} kept no recordings')


def kept(root, *parts):
    """The path of a file of a pass's readings, or None where there is none or a link leads to it: a pass runs the code of a branch, which can make a link to anything."""
    path = os.path.join(root, *parts)
    if os.path.realpath(path) != os.path.join(os.path.realpath(root), *parts): return None
    return path if os.path.isfile(path) else None


def names_in(folder):
    try: return sorted(os.listdir(folder))
    except (FileNotFoundError, NotADirectoryError): return []


def specs_of(suite):
    yield from suite.get('specs', [])
    for child in suite.get('suites', []): yield from specs_of(child)


def holds(report, page, hosts):
    """Whether a batch's report says that a worker of it walked the page: the rule of Foresay's own `pages_of_workers` (replay_pass.py). None where there is no report to read."""
    if report is None: return None
    try:
        with open(report, encoding='utf-8') as f: suite = json.load(f)
        for spec in specs_of(suite):
            address = urllib.parse.urlsplit(spec.get('title', '').removeprefix('keyboard walk of '))
            if address.hostname in hosts and address.port == int(page) and any(test.get('results') for test in spec.get('tests', [])): return True
    except (OSError, ValueError, TypeError, AttributeError, RecursionError): return None
    return False


def batches_with(root, versions, page, hosts):
    """[(version, batch, its files to send)] of the batches that hold the page. One whose report cannot be read is named on stderr."""
    found = []
    for version in versions:
        for batch in names_in(os.path.join(root, version, 'batches')):
            parts = (version, 'batches', batch)
            held = holds(kept(root, *parts, 'report.json'), page, hosts)
            if held is None: print(f'foresay-gate: left out {version}/{batch}, which has no report to say what pages it holds', file=sys.stderr)
            if held: found.append((version, batch, [each for each in names_in(os.path.join(root, *parts)) if OF_A_BATCH.fullmatch(each) and kept(root, *parts, each)]))
    return found


def bind_of(root, name):
    """The address the saved pages of a pass were served at."""
    try:
        with open(os.path.join(root, 'recordings.json'), encoding='utf-8') as f: return json.load(f).get('bind')
    except (OSError, ValueError, AttributeError): refuse(f'the recordings.json of the pass {name} cannot be read')


def versions_of(root, name, asked):
    """The browser versions to send: the one asked for, or every one the pass read."""
    read = [each for each in names_in(root) if VERSION.fullmatch(each)]
    if not asked: return read
    if asked[0] not in read: refuse(f'the pass {name} has no reading of browser {asked[0]}')
    return list(asked)


def recording(name, page, *rest):
    large = rest[-1:] == ('--large',)
    asked = rest[:-1] if large else rest
    if state(of_pass(name))['state'] == 'under way': refuse(f'the pass {name} is under way')
    if not PAGE.fullmatch(page): refuse(f'{page!r} is no page: five digits')
    if len(asked) > 1 or (asked and not VERSION.fullmatch(asked[0])): refuse('say recording <name> <page> [<browser version>] [--large]')
    refuse_removed(name)
    root = readings_of(name)
    batches = batches_with(root, versions_of(root, name, asked), page, {bind_of(root, name), 'capture-host'} - {None})
    if not any(each.startswith('recording-') for _, _, files in batches for each in files): refuse(f'the recordings of the pass {name} hold no page {page}' + (f' of browser {asked[0]}' if asked else ''))
    files = [(each,) for each in ('recordings.json', 'sweep-plans.json') if kept(root, each)]
    files += [(version, 'batches', batch, each) for version, batch, of_batch in batches for each in of_batch]
    send(root, f'recording-{name}-{page}', page, files, large)


def send(root, folder, page, files, large):
    """The archive on stdout, its size said first. Its only.txt is the gate's own: compare_replays.py takes a folder whose every page is asked for as a whole pass and refuses it without one."""
    only = f'{page}\n'.encode()
    size = len(only) + sum(os.stat(os.path.join(root, *parts)).st_size for parts in files)
    said = f'{folder}: {size / 1024 / 1024:.1f} MiB before it is packed'
    if size > RECORDING_LIMIT and not large: refuse(f'{said}, over the limit of {RECORDING_LIMIT // 1024 // 1024} MiB: add --large')
    print(f'foresay-gate: {said}', file=sys.stderr, flush=True)
    # Level 1: most of the bytes are packed already.
    with gzip.GzipFile(fileobj=sys.stdout.buffer, mode='wb', compresslevel=1) as packed, tarfile.open(fileobj=packed, mode='w|') as tar:
        entry = tarfile.TarInfo(f'{folder}/only.txt')
        entry.size, entry.mtime = len(only), int(time.time())
        tar.addfile(entry, io.BytesIO(only))
        for parts in files: tar.add(os.path.join(root, *parts), arcname='/'.join((folder, *parts)), recursive=False)


# Where the server's figures are read. The tests move them; sshd takes no such variable from a caller.
PROC, SYS, ROOT = (os.environ.get(f'FORESAY_GATE_{name}', at) for name, at in (('PROC', '/proc'), ('SYS', '/sys'), ('ROOT', '/')))
# The first columns of a processor's line in /proc/stat, in their order.
CPU_MODES = ('user', 'nice', 'system', 'idle', 'io_wait')
SENSORS = ('k10temp', 'coretemp')      # the drivers of a processor's own heat, of AMD and of Intel


def text_of(*parts):
    with open(os.path.join(*parts), encoding='utf-8') as f: return f.read()


def processors():
    ticks = os.sysconf('SC_CLK_TCK')
    seconds = {}
    for line in text_of(PROC, 'stat').splitlines():
        name, *spent = line.split()
        if re.fullmatch(r'cpu\d+', name): seconds[name[3:]] = {mode: int(value) / ticks for mode, value in zip(CPU_MODES, spent, strict=False)}
    if not seconds: raise ValueError('no processor')
    return {'logical_cpus': len(seconds), 'cpu_seconds': seconds}


def load():
    one, five, fifteen = text_of(PROC, 'loadavg').split()[:3]
    return {'load': {'1': float(one), '5': float(five), '15': float(fifteen)}}


def waited(resource):
    """Seconds that some work, and all of it, waited for the resource since the start. The kernel counts microseconds."""
    lines = (line.split() for line in text_of(PROC, 'pressure', resource).splitlines())
    return {kind: int(dict(each.split('=') for each in rest)['total']) / 1e6 for kind, *rest in lines if kind in ('some', 'full')}


def memory():
    kib = {name: int(rest.split()[0]) for name, rest in (line.split(':', 1) for line in text_of(PROC, 'meminfo').splitlines())}
    return {'memory_bytes': {'total': kib['MemTotal'] * 1024, 'available': kib['MemAvailable'] * 1024}}


def disk(path):
    at = os.statvfs(path)
    if not at.f_blocks: raise ValueError('no disk')
    return {'total': at.f_blocks * at.f_frsize, 'used': (at.f_blocks - at.f_bfree) * at.f_frsize, 'available': at.f_bavail * at.f_frsize}


def heat():
    hwmon = os.path.join(SYS, 'class/hwmon')
    for each in sorted(os.listdir(hwmon)):
        sensor = text_of(hwmon, each, 'name').strip()
        if sensor in SENSORS: return {'temperature_celsius': {sensor: int(text_of(hwmon, each, 'temp1_input')) / 1000}}
    return {}


def passes():
    """How many passes run and how many wait for their turn. A pass whose unit is gone without an end is neither."""
    at_work = units_at_work(open_passes())
    if at_work is None: return {}
    # foresay-loop makes a pass's out folder only once it has its turn.
    running = sum(any(os.path.isdir(os.path.join(OUT, folder)) for folder in (f'{name}.unfinished', name)) for name in at_work)
    return {'passes': {'running': running, 'waiting': len(at_work) - running}}


def another_disk():
    """The home's disk is told only where it is another one than the root's."""
    try: return os.stat(HOME).st_dev != os.stat(ROOT).st_dev
    except OSError: return False


def read_or_nothing(part):
    """A part that cannot be read is left out, so that it is missing and never 0, and the others still go."""
    try: return part()
    except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError): return {}


def figures():
    answer = {}
    for part in (processors, load, memory, heat, passes): answer.update(read_or_nothing(part))
    pressure = {resource: found for resource in ('cpu', 'memory', 'io') if (found := read_or_nothing(lambda: waited(resource)))}
    if pressure: answer['pressure_seconds'] = pressure
    places = {'root': ROOT, 'home': HOME} if another_disk() else {'root': ROOT}
    disks = {name: found for name, path in places.items() if (found := read_or_nothing(lambda: disk(path)))}
    if disks: answer['disk_bytes'] = disks
    print(json.dumps(answer))


def main(words):
    asks = {'submit': submit, 'status': status, 'log': log, 'fetch': fetch, 'recording': recording, 'figures': figures, 'keep': keep, 'release': release}
    if not words or words[0] not in asks: refuse(f'say one of {", ".join(asks)}')
    ask = asks[words[0]]
    try: inspect.signature(ask).bind(*words[1:])
    except TypeError: refuse(f'{words[0]} is not asked so')
    try: ask(*words[1:])
    except subprocess.CalledProcessError as error: refuse(f'{error.cmd[0]} ended {error.returncode}: {error.stderr or ""}')


# sshd starts the gate with no words of its own, so `read` is never a key's to ask for.
if __name__ == '__main__': read(*sys.argv[2:]) if sys.argv[1:2] == ['read'] else main(shlex.split(os.environ.get('SSH_ORIGINAL_COMMAND', '')))
