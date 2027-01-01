#!/usr/bin/env python3
"""What of Foresay's passes on the compute server is kept, and what is removed (A11-1239). Run as foresay.

    foresay_tidy.py list      says what would be removed and how much that frees; nothing changes
    foresay_tidy.py remove    removes it, and from then on the runs before each pass and once a day remove too
    foresay_tidy.py auto      what those runs do: `remove` once one `remove` was made by hand, `list` until then
    foresay_tidy.py before-pass <dev_loop.sh's arguments>
                              what foresay-loop does before every pass, also one started by hand: refuses a --before whose readings were removed, runs `auto`, and ends 75 where the disk is still too full

Kept whole: a pass under way or waiting (also one started by hand), and a pass with a file `keep` in one of its folders.
Raw readings stay for: each pass that one under way names with --before, the newest three full passes that ended well, every full pass of the last 48 hours and every other pass of the last 24. With less than 60 GB free the
run before a pass takes both ages down to one hour, oldest first, until 60 GB are free. The scratch of a pass's scoring, which no comparison reads, goes one hour after the pass ended, whatever its age, also of
a full pass or one named with --before, unless a pass under way reads that very folder. Tables, misses and logs stay. An unfinished reading older than 24 hours goes, also of a pass whose readings stay,
unless the pass is under way or marked `keep`. Only the names written here are removed, below ~/.local/share/a11ign, and never through a link."""
import contextlib, fcntl, glob, json, os, re, shutil, subprocess, sys, time

HOME = os.environ['HOME']
SHARE = os.path.join(HOME, '.local/share/a11ign')
RUNS, LOOP = os.path.join(HOME, 'runs'), os.path.join(SHARE, 'dev-loop')
OUT = os.path.join(LOOP, 'out')
HOUR, GB = 3600, 10 ** 9
READINGS_AGE, FULL_READINGS_AGE, UNFINISHED_AGE = 24 * HOUR, 48 * HOUR, 24 * HOUR      # by when the pass last wrote
SCRATCH_AGE = HOUR      # by when the pass ended
SHORT_AGE = HOUR      # what both ages of readings come down to where room is short
QUIET_AGE = 48 * HOUR      # a pass with no end that has written nothing for this long is under way only where its unit is active
FULL_KEPT = 3
FLOOR = 30 * GB      # with less free than this no pass is begun
ROOM_WANTED = 60 * GB      # with less free than this the run before a pass takes the ages of readings down
NOT_BEGUN = 75      # the exit of a pass that was not begun for want of disk
# What scoring writes in an out folder and no comparison reads. What they do read stays: pass.json, dev-figure.json, scored/, only/after/scored, units/ (next_batch.py, miss_groups.py and why.py read the pass
# before's) and replay-work/sweep-plans.json (why.py): of replay-work only its folders go.
SCRATCH = ('work', 'scrolled', 'replayed', 'replayed-before', 'replay-work/*', 'only/*/work', 'only/*/readings')
UNFINISHED = re.compile(r'pass-(.+)-\d{8}T\d{6}Z-\d+')      # dev_loop.sh's name of a reading until every build of it was read
READINGS_NAME = re.compile(r'pass-(.+)|spoiled-pass-(.+?)(?:-\d{8}T\d{6}Z-\d+)?')      # and what it keeps of a spoiled reading's recordings
PROC = os.environ.get('FORESAY_GATE_PROC', '/proc')      # sshd takes no such variable from a caller
KEEP, REMOVED = 'keep', 'readings-removed'
REMOVAL_ON = os.path.join(LOOP, 'tidy-on')      # there once a removal was made by hand: until then the runs nobody asked for only list
SAID = os.path.join(LOOP, 'tidy.log')      # what the daily runs said
ONE_REMOVAL, NAMES = 'tidy.lock', 'tidy-names.lock'
KINDS = ('readings', 'scratch', 'unfinished')


def names_in(folder):
    try: return sorted(os.listdir(folder))
    except (FileNotFoundError, NotADirectoryError): return []


def own(path):
    """Whether `path` is a folder of Foresay's data that no link leads to or through: a pass runs the code of a branch, which can make a link to anything."""
    below = os.path.relpath(path, SHARE)
    return not below.startswith('..') and os.path.realpath(path) == os.path.join(os.path.realpath(SHARE), below) and os.path.isdir(path)


def run_of(name): return os.path.join(RUNS, name)


def pass_of_readings(entry):
    """The pass whose readings the folder `readings/<entry>` holds, or None."""
    found = READINGS_NAME.fullmatch(entry)
    return (found[1] or found[2]) if found else None


def readings_of(name):
    """Its readings: in a home of its own, or in the shared one, where those of the passes of before each had theirs are."""
    return [folder for home in (f'{LOOP}-{name}', LOOP) for entry in names_in(os.path.join(home, 'readings'))
            if pass_of_readings(entry) == name and own(folder := os.path.join(home, 'readings', entry))]


def outs_of(name): return [folder for folder in (os.path.join(OUT, name), os.path.join(OUT, f'{name}.unfinished')) if own(folder)]


def all_names():
    names = set(names_in(RUNS)) | {each.removesuffix('.unfinished') for each in names_in(OUT)}
    names |= {each.removeprefix('dev-loop-') for each in names_in(SHARE) if each.startswith('dev-loop-') and os.path.isdir(os.path.join(SHARE, each))}
    names |= {pass_of_readings(each) for each in names_in(os.path.join(LOOP, 'readings'))}
    return sorted(names - {'', None})


def object_in(path):
    """The JSON object of a file; an empty one where there is no such file, None where it is there and cannot be read: what it would keep is then not known."""
    try:
        with open(path, encoding='utf-8') as f: said = json.load(f)
    except (FileNotFoundError, NotADirectoryError): return {}
    except (OSError, ValueError): return None
    return said if isinstance(said, dict) else None


def told(out):
    """What the pass.json of an out folder says."""
    return object_in(os.path.join(out, 'pass.json'))


def time_of(path):
    try: return os.lstat(path).st_mtime
    except OSError: return None


def touched(name):
    """When the pass last wrote. By its files: a folder's own time moves when something in it is removed."""
    files = [os.path.join(run_of(name), each) for each in ('ended', 'log')]
    files += [os.path.join(out, each) for out in outs_of(name) for each in ('pass.json', 'dev-figure.json', 'only-pages.json')]
    files += [os.path.join(readings, 'recordings.json') for readings in readings_of(name)]
    for paths in (files, (run_of(name), *outs_of(name), *readings_of(name))):
        if times := [at for at in map(time_of, paths) if at is not None]: return max(times)
    return 0


def full_since(name):
    """When the pass's figure was made, where it is a full pass: one that read the whole set."""
    out = os.path.join(OUT, name)
    said = told(out)
    if said is None or any(said.get(each) for each in ('only', 'replay', 'scoreOnly')): return None
    return time_of(os.path.join(out, 'dev-figure.json'))


def ended_well(name):
    """Whether the pass ended with exit 0. One started by hand wrote no exit: dev_loop.sh ends before its pass.json where the figure or the crash check fails."""
    if not os.path.isdir(run_of(name)): return os.path.isfile(os.path.join(OUT, name, 'pass.json'))
    try:
        with open(os.path.join(run_of(name), 'ended'), encoding='utf-8') as f: return f.read().strip() == '0'
    except FileNotFoundError: return False


def unit_is_active(name):
    asked = subprocess.run(['systemctl', '--user', 'is-active', '--quiet', f'foresay-pass-{name}'], timeout=30, check=False, env={**os.environ, 'XDG_RUNTIME_DIR': f'/run/user/{os.getuid()}'})
    return asked.returncode == 0


def is_open(name, now):
    """Under way or waiting. A pass with no end that has not written for two days is only that where its unit is still active."""
    if not os.path.isdir(run_of(name)) or os.path.exists(os.path.join(run_of(name), 'ended')): return False
    return touched(name) > now - QUIET_AGE or unit_is_active(name)


def written_before(name):
    """The pass that `submit` wrote down this one is compared with, or None."""
    try:
        with open(os.path.join(run_of(name), 'before'), encoding='utf-8') as f: return f.read().strip()
    except FileNotFoundError: return None


def pass_named(out):
    """The pass an out folder given to --before is of."""
    return os.path.basename(out.rstrip('/')).removesuffix('.unfinished')


def befores(words):
    """The passes that a command's words name with --before."""
    return [pass_named(value) for word, value in zip(words, words[1:]) if word == '--before']


def command_lines():
    """The words of each running command of this server that can be read."""
    for process in names_in(PROC):
        if not process.isdigit(): continue
        try:
            with open(os.path.join(PROC, process, 'cmdline'), 'rb') as f: yield f.read().decode(errors='replace').split('\0')
        except OSError: continue      # it has ended, or is another user's


def named_by_processes():
    """The passes that a running command names with --before: a pass of the gate's, also one handed in before it wrote that down, and one started by hand, which has no folder in runs/."""
    return {name for words in command_lines() for name in befores(words)}


def written_by_processes():
    """The passes whose out folder a running command names, other than to compare with it: under way, also where started by hand."""
    below = OUT + os.sep
    return {pass_named(word[len(below):].split(os.sep)[0]) for words in command_lines() for previous, word in zip(['', *words], words) if word.startswith(below) and previous != '--before'}


def ended_at(name, now):
    """When a pass that is not under way ended. One started by hand wrote no end: its pass.json is its last word, and one that stopped before that is over after a day without a write."""
    if os.path.isdir(run_of(name)): return time_of(os.path.join(run_of(name), 'ended')) or touched(name)
    said = time_of(os.path.join(OUT, name, 'pass.json'))
    if said and not os.path.isdir(os.path.join(OUT, f'{name}.unfinished')): return said
    return touched(name) if touched(name) < now - UNFINISHED_AGE else None


def readings_named_by_processes():
    """The readings that a running command is given to read: a score or a replay of another pass's, which its pass.json says only once it has ended."""
    return {os.path.realpath(value) for words in command_lines() for word, value in zip(words, words[1:]) if word in ('--readings', '--recordings', '--score-only', '--replay')}


def unreadable_of(name):
    """The pass.json files of a pass that are there and cannot be read."""
    return [os.path.join(out, 'pass.json') for out in outs_of(name) if told(out) is None]


def mark_of(name):
    """The first line of the pass's `keep`, from whichever of its folders has one; None where none has."""
    for folder in (run_of(name), f'{LOOP}-{name}', *outs_of(name), *readings_of(name)):
        path = os.path.join(folder, KEEP)
        if not os.path.lexists(path): continue
        try:
            with open(path, encoding='utf-8', errors='replace') as f: return f.readline().strip()
        except OSError: return ''
    return None


def age_kept(name, short):
    if short: return SHORT_AGE
    return FULL_READINGS_AGE if full_since(name) else READINGS_AGE


def kept_passes(names, now, short):
    """({name: [why its readings stay]}, the passes under way or waiting, those marked `keep`). With `short`, room is short."""
    why, under_way, marked = {}, written_by_processes(), set()
    def keep(name, reason): why.setdefault(name, []).append(reason)
    for name in named_by_processes(): keep(name, 'named with --before by a pass that runs')
    for name in names:
        if (mark := mark_of(name)) is not None:
            marked.add(name)
            keep(name, f'marked to keep: {mark}'.removesuffix(': '))
        if is_open(name, now):
            under_way.add(name)
            if before := written_before(name): keep(before, f'named with --before by {name}')
        if name in under_way: keep(name, 'under way or waiting')
        if unreadable_of(name): keep(name, 'its pass.json cannot be read')
        if touched(name) > now - (age := age_kept(name, short)): keep(name, f'of the last {age // HOUR} hours')
    full = sorted((name for name in names if full_since(name) and ended_well(name)), key=full_since, reverse=True)
    for name in full[:FULL_KEPT]: keep(name, f'one of the newest {FULL_KEPT} full passes')
    return why, under_way, marked


def scratch_of(name):
    return [folder for out in outs_of(name) for pattern in SCRATCH for folder in sorted(glob.glob(os.path.join(glob.escape(out), pattern))) if own(folder)]


def last_full():
    """(the readings of the last full pass, the file that cannot be read where they are not known)."""
    path = os.path.join(SHARE, 'dev-loop-last-full.json')
    named = object_in(path)
    if named is None: return None, [path]
    out = named.get('out')
    if not isinstance(out, str): return None, []
    said = told(out)
    if said is None: return None, [os.path.join(out, 'pass.json')]
    return said.get('readings'), []


def pointed_at():
    """The readings this server names as the ones to go on from, whatever the age of their pass: those of the last full pass, and recordings/current of the shared home."""
    named = [os.path.join(LOOP, 'recordings', 'current'), last_full()[0]]
    return {os.path.realpath(each) for each in named if isinstance(each, str)}


def holds(folder, needed):
    """Whether `folder` is, or has in it, readings that are needed."""
    real = os.path.realpath(folder)
    return any(each == real or each.startswith(real + os.sep) for each in needed)


def last_written(folder):
    return max(time_of(os.path.join(at, each)) or 0 for at, folders, files in os.walk(folder) for each in ('.', *folders, *files))


def old_unfinished(names, untouchable, now):
    """(the pass, the folder) of each unfinished reading that has not been written for a day."""
    for home in (LOOP, *(f'{LOOP}-{name}' for name in names)):
        below = os.path.join(home, 'readings', 'unfinished')
        for each in names_in(below):
            found, folder = UNFINISHED.fullmatch(each), os.path.join(below, each)
            if not found or found[1] in untouchable or not own(folder) or os.path.lexists(os.path.join(folder, KEEP)): continue
            if last_written(folder) < now - UNFINISHED_AGE: yield found[1], folder


def readings_read(name):
    """The readings that the out folders of a pass say they read."""
    return {os.path.realpath(readings) for out in outs_of(name) if isinstance(readings := (told(out) or {}).get('readings'), str)}


def unread(broken, needed_by):
    """What is said of the files that cannot be read: `broken` {pass: files}, `needed_by` those that leave it unknown which readings are needed."""
    def relative(path): return os.path.relpath(path, HOME)
    left = [f'foresay-tidy: {relative(path)} cannot be read: its pass keeps its raw readings' for paths in broken.values() for path in paths]
    return left + [f'foresay-tidy: {relative(path)} cannot be read, so which readings are needed is not known: no readings are removed until it is mended or removed' for path in needed_by]


def choose(now, short=False):
    """(why readings are kept, [(kind, pass, folder) to remove], what to say of files that cannot be read). The kinds are those of `KINDS`."""
    names = all_names()
    kept, under_way, marked = kept_passes(names, now, short)
    # A replay or a scoring reads another pass's readings: those stay with it. Scratch stays only where a pass under way reads it.
    needed = pointed_at().union(readings_named_by_processes(), *map(readings_read, kept))
    broken = {name: paths for name in names if (paths := unreadable_of(name))}
    # Where a pass under way or marked `keep`, or the last full pass, cannot say what it reads, no readings go at all: any of them may be the ones.
    needed_by = [*last_full()[1], *(path for name, paths in broken.items() if name in under_way | marked for path in paths)]
    read_now = set().union(*(readings_read(name) for name in under_way | named_by_processes()))
    read_now.update(*(readings_read(before) for name in under_way if (before := written_before(name))))
    gone = []
    for name in names:
        # A replay's readings are in its own out folder (replayed/): they are readings, and no scratch.
        replayed = [folder for folder in scratch_of(name) if holds(folder, readings_read(name))]
        if name not in kept: gone += [('readings', name, folder) for folder in (*readings_of(name), *replayed) if not holds(folder, needed)]
        if name in under_way or name in marked or (ended := ended_at(name, now)) is None or ended > now - SCRATCH_AGE: continue
        gone += [('scratch', name, folder) for folder in scratch_of(name) if folder not in replayed and not holds(folder, read_now)]
    gone += [('unfinished', name, folder) for name, folder in old_unfinished(names, under_way | marked, now) if not holds(folder, needed)]
    if needed_by: gone = [each for each in gone if each[0] == 'scratch']
    return kept, gone, unread(broken, needed_by)


def size(folder, counted):
    """The bytes the folder holds on the disk; a file with two names counts once."""
    total = 0
    for at, folders, files in os.walk(folder):
        for each in ('.', *folders, *files):
            try: found = os.lstat(os.path.join(at, each))
            except FileNotFoundError: continue      # a pass that runs took it away meanwhile
            if (found.st_dev, found.st_ino) not in counted: total += found.st_blocks * 512
            counted.add((found.st_dev, found.st_ino))
    return total


@contextlib.contextmanager
def same_time(folder):
    """What is written or removed in it leaves the folder as old as it was."""
    before = os.stat(folder)
    try: yield
    finally: os.utime(folder, ns=(before.st_atime_ns, before.st_mtime_ns))


def mark_removed(name):
    """Written before the readings go, so that no --before is let through while they do. False where it could not be written: a full disk must not stop what frees it."""
    try:
        for folder in (run_of(name), *outs_of(name)):
            path = os.path.join(folder, REMOVED)
            if not os.path.isdir(folder) or removed_in(folder): continue
            with same_time(folder), open(path, 'w', encoding='utf-8') as f: f.write(time.strftime('%Y-%m-%d\n', time.gmtime()))
    except OSError: return False
    return True


def removed_in(folder):
    try:
        with open(os.path.join(folder, REMOVED), encoding='utf-8') as f: return f.read().strip()
    except (FileNotFoundError, NotADirectoryError): return ''


def removed_on(name):
    """The day the pass's readings were removed, or None."""
    return next((day for folder in (run_of(name), os.path.join(OUT, name), os.path.join(OUT, f'{name}.unfinished')) if (day := removed_in(folder))), None)


@contextlib.contextmanager
def locked(name):
    os.makedirs(LOOP, exist_ok=True)
    with open(os.path.join(LOOP, name), 'a', encoding='utf-8') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def free_bytes():
    told_by_test = os.environ.get('FORESAY_GATE_FREE_BYTES')      # sshd takes no such variable from a caller
    return int(told_by_test) if told_by_test else shutil.disk_usage(HOME).free


def gb(count): return f'{count / GB:.1f} GB'


def too_full():
    """Why no pass is begun, or None."""
    free = free_bytes()
    return f'{gb(free)} free, and no pass begins with less than {gb(FLOOR)}' if free < FLOOR else None


def by_kind(sizes):
    """The sum of [(kind, bytes)], in all and of each kind."""
    of_kind = {kind: sum(held for each, held in sizes if each == kind) for kind in KINDS}
    return f'{gb(sum(of_kind.values()))} ({", ".join(f"{kind} {gb(held)}" for kind, held in of_kind.items())})'


def enough_of(gone):
    """Of what may go, the oldest passes' first, and no more than brings the free room to what is wanted."""
    counted, room, taken = set(), free_bytes(), []
    for each in sorted(gone, key=lambda each: (touched(each[1]), each[1])):
        if room >= ROOM_WANTED: break
        room += size(each[2], counted)
        taken.append(each)
    return taken


def of_an_ended_pass(gone, now):
    """The readings that may go at the short age: those of a pass that is known to have ended. A pass started by hand without --pass names its readings by a number, which nothing ties to it while it runs."""
    return [each for each in gone if ended_at(each[1], now) is not None]


def delete(say, short=False):
    """Removes what `choose` names, with `short` only as much of it as makes the room wanted. Returns [(kind, bytes)] of what went."""
    with locked(NAMES):      # a `submit` meanwhile either is seen here or sees the marks
        now = time.time()
        _, gone, warnings = choose(now, short)
        if not short:
            for line in warnings: say(line)
        if short: gone = enough_of(of_an_ended_pass(gone, now))
        unmarked = [name for name in {name for kind, name, _folder in gone if kind == 'readings'} if not mark_removed(name)]
    went, counted = [], set()
    for kind, _name, folder in gone:
        try:
            held = size(folder, counted)
            with same_time(os.path.dirname(folder)): shutil.rmtree(folder)      # a link in it goes, and not what it points to
        except OSError as error:      # the others still go
            say(f'foresay-tidy: could not remove {os.path.relpath(folder, HOME)}: {error}')
            continue
        went.append((kind, held))
        say(f'foresay-tidy: removed {gb(held)}: {os.path.relpath(folder, HOME)}')
    for name in unmarked:      # there is room now
        if not mark_removed(name): say(f'foresay-tidy: could not write down that the readings of {name} were removed')
    return went


def remove(tell, make_room=False):
    """One removal at a time. With `make_room`, as before a pass, short room takes the ages down. A line that cannot be written, on a full disk, stops nothing."""
    def say(line):
        with contextlib.suppress(OSError): tell(line)
    with locked(ONE_REMOVAL):
        went = delete(say)
        if make_room and free_bytes() < ROOM_WANTED:
            say(f'foresay-tidy: under {gb(ROOM_WANTED)} free: readings older than one hour go too, the oldest first, until there is that much')
            went += delete(say, short=True)
    say(f'foresay-tidy: removed {len(went)} folders and freed {by_kind(went)}; {gb(free_bytes())} free')


def listing(say, each=True):
    """What `remove` would do. With `each`, every pass whose readings are kept and why, and every folder; without it the sum alone, and nothing where nothing would go. Returns how many folders would."""
    kept, gone, warnings = choose(time.time())
    for line in warnings: say(line)
    if not (each or gone): return 0
    counted, sizes = set(), []
    if each:
        for name, reasons in sorted(kept.items()): say(f'foresay-tidy: keeps the readings of {name}: {"; ".join(reasons)}')
    for kind, _name, folder in gone:
        sizes.append((kind, size(folder, counted)))
        if each: say(f'foresay-tidy: would remove {gb(sizes[-1][1])}: {os.path.relpath(folder, HOME)}')
    say(f'foresay-tidy: would remove {len(gone)} folders and free {by_kind(sizes)}; {gb(free_bytes())} free')
    return len(gone)


def unasked(say, make_room=False):
    """The run before a pass and the daily one: they remove only once a removal was made by hand."""
    if os.path.exists(REMOVAL_ON): remove(say, make_room)
    elif listing(say, each=False):
        say('foresay-tidy: nothing was removed: the first removal is made by hand (ansible/compute-tidy.yml)')


def before_pass(words, say):
    """Before a pass begins. A removal that fails says so and changes nothing else: only the room left decides."""
    for name in befores(words):
        if day := removed_on(name):
            say(f'foresay-tidy: the pass {name}: its readings were removed on {day}')
            sys.exit(2)
    try: unasked(say, make_room=True)
    except Exception as error: say(f'foresay-tidy: the removal failed: {error!r}')
    if why := too_full():
        say(f'foresay-tidy: the pass was not begun: {why}')
        sys.exit(NOT_BEGUN)


def main(words):
    def say(line): print(line, flush=True)
    if words == ['list']: listing(say)
    elif words == ['remove']:
        os.makedirs(LOOP, exist_ok=True)
        with open(REMOVAL_ON, 'a', encoding='utf-8'): pass
        remove(say)
    elif words == ['auto']:
        os.makedirs(LOOP, exist_ok=True)
        with open(SAID, 'a', encoding='utf-8') as log:
            def keep_said(line):
                say(line)
                print(time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), line, file=log, flush=True)
            unasked(keep_said)
    elif words[:1] == ['before-pass']: before_pass(words[1:], say)
    else: sys.exit('foresay-tidy: say one of list, remove, auto, before-pass')


if __name__ == '__main__': main(sys.argv[1:])
