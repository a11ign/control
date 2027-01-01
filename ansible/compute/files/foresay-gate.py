#!/usr/bin/env python3
"""What another computer may do as foresay on this server: hand in a pass, ask after it and fetch what it found. sshd runs this for the keys of `foresay_submitters` whatever they ask for (compute-server.yml), and it gives no shell.

    submit <name> <commit> --full <why> | --only <pages> --before <name>
    status [<name>]
    log <name>
    fetch <name>        a .tar.gz of what the pass found

The commit is one of a branch of Foresay's own repository. GitHub hands out a commit of anybody's fork by its number alone, so the number is looked for in the branches."""
import inspect, json, os, re, shlex, shutil, subprocess, sys, time

HOME = os.environ['HOME']
RUNS, LOOP = os.path.join(HOME, 'runs'), os.path.join(HOME, '.local/share/a11ign/dev-loop')
OUT, WALK_STARTS = os.path.join(LOOP, 'out'), os.path.join(LOOP, 'cache/earlier-probes')
BUILT = ('bundle', 'pack', 'mirror', 'projects', 'cache', 'batches')      # what a pass makes in its home for itself alone; `readings` stays, for a later --before
NAME, COMMIT, PAGES = re.compile(r'[a-z0-9][a-z0-9-]{0,39}'), re.compile(r'[0-9a-f]{40}'), re.compile(r'\d{5}(,\d{5})*|worst:\d{1,3}')
WAIT = '14400'      # seconds a pass waits for the one before it
COPY_LIMIT_MIB = '3072'      # what the kernel holds each copy to here: the largest page came to 2374 of the usual 2304, and 24 copies at this limit fit in the server's memory
LOOK_EVERY = float(os.environ.get('FORESAY_GATE_LOOK_EVERY', 10))      # seconds between two looks at the pass another waits for


def refuse(why): sys.exit(f'foresay-gate: {why}')


def named(name):
    if not NAME.fullmatch(name): refuse(f'{name!r} is no name of a pass: small letters, digits and hyphens, 40 at most')
    return name


def of_pass(name):
    if not os.path.isdir(os.path.join(RUNS, named(name))): refuse(f'there is no pass {name}')
    return name


def git(*words): return subprocess.run(['git', '-C', os.path.join(HOME, 'repo'), *words], check=True, capture_output=True, text=True).stdout


def submit(name, commit, *asked):
    named(name)
    if not COMMIT.fullmatch(commit): refuse('the commit is given in full, 40 characters')
    if len(asked) == 4 and asked[0] == '--only' and PAGES.fullmatch(asked[1]) and asked[2] == '--before': asked = (*asked[:3], os.path.join(OUT, of_pass(asked[3])))
    elif len(asked) != 2 or asked[0] != '--full': refuse('say --full <why>, or --only <pages> --before <name>')
    git('fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*')
    try: held = git('branch', '-r', '--contains', commit)
    except subprocess.CalledProcessError: held = ''
    if not held.strip(): refuse(f'{commit} is in no branch of the repository')
    folder = os.path.join(RUNS, name)
    try: os.makedirs(folder)
    except FileExistsError: refuse(f'there is a pass {name} already')
    git('worktree', 'add', '-q', '--detach', os.path.join(folder, 'repo'), commit)
    # AE_PAGE_CLOCK: a page's own clock is held, so what it says does not hang on how busy this server is. A commit from before A11-1201 does not know it.
    subprocess.run(['systemd-run', '--user', '--quiet', '--collect', f'--unit=foresay-pass-{name}', f'--setenv=FORESAY_REPO={folder}/repo', f'--setenv=DEV_LOOP_HOME={LOOP}-{name}', f'--setenv=COPY_LIMIT_MIB={COPY_LIMIT_MIB}', '--setenv=AE_PAGE_CLOCK=1', '--',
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
            for each in BUILT: shutil.rmtree(os.path.join(home, each), ignore_errors=True)      # a link in it goes, and not what it points to
    with open(os.path.join(folder, 'ended'), 'w', encoding='utf-8') as f: f.write(f'{ended}\n')


def has_ended(name):
    """Waits for a pass's end. False where its unit is gone and wrote none. Passes are read side by side, so the one named by --before may still be under way."""
    while True:
        at_work = subprocess.run(['systemctl', '--user', 'is-active', '--quiet', f'foresay-pass-{name}']).returncode == 0      # asked first: a pass that ends in between has written its end
        if os.path.exists(os.path.join(RUNS, name, 'ended')): return True
        if not at_work: return False
        time.sleep(LOOK_EVERY)


def state(name):
    try:
        with open(os.path.join(RUNS, name, 'ended'), encoding='utf-8') as f: ended = int(f.read())
    except FileNotFoundError: return {'pass': name, 'state': 'under way'}
    return {'pass': name, 'state': 'done' if ended == 0 else 'failed', 'exit': ended}


def status(name=None):
    for each in [of_pass(name)] if name else sorted(os.listdir(RUNS)) if os.path.isdir(RUNS) else []: print(json.dumps(state(each)))


def log(name):
    try: os.execvp('tail', ['tail', '-n', '200', os.path.join(RUNS, of_pass(name), 'log')])
    except OSError as error: refuse(str(error))


def fetch(name):
    found = [folder for folder in (of_pass(name), f'{name}.unfinished') if os.path.isdir(os.path.join(OUT, folder))]
    if not found: refuse(f'the pass {name} has found nothing yet')
    sys.stdout.flush()
    os.execvp('tar', ['tar', '-czf', '-', '-C', OUT, *found])


def main(words):
    asks = {'submit': submit, 'status': status, 'log': log, 'fetch': fetch}
    if not words or words[0] not in asks: refuse(f'say one of {", ".join(asks)}')
    ask = asks[words[0]]
    try: inspect.signature(ask).bind(*words[1:])
    except TypeError: refuse(f'{words[0]} is not asked so')
    try: ask(*words[1:])
    except subprocess.CalledProcessError as error: refuse(f'{error.cmd[0]} ended {error.returncode}: {error.stderr or ""}')


# sshd starts the gate with no words of its own, so `read` is never a key's to ask for.
if __name__ == '__main__': read(*sys.argv[2:]) if sys.argv[1:2] == ['read'] else main(shlex.split(os.environ.get('SSH_ORIGINAL_COMMAND', '')))
