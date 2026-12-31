#!/usr/bin/env python3
"""What another computer may do as foresay on this server: hand in a pass, ask after it and fetch what it found. sshd runs this for the keys of `foresay_submitters` whatever they ask for (compute-server.yml), and it gives no shell.

    submit <name> <commit> --full <why> | --only <pages> --before <name>
    status [<name>]
    log <name>
    fetch <name>        a .tar.gz of what the pass found

The commit is one of a branch of Foresay's own repository. GitHub hands out a commit of anybody's fork by its number alone, so the number is looked for in the branches."""
import inspect, json, os, re, shlex, subprocess, sys, tarfile

HOME = os.environ['HOME']
RUNS, OUT = os.path.join(HOME, 'runs'), os.path.join(HOME, '.local/share/a11ign/dev-loop/out')
NAME, COMMIT, PAGES = re.compile(r'[a-z0-9][a-z0-9-]{0,39}'), re.compile(r'[0-9a-f]{40}'), re.compile(r'\d{5}(,\d{5})*|worst:\d{1,3}')
WAIT = '14400'      # seconds a pass waits for the one before it
COPY_LIMIT_MIB = '3072'      # what the kernel holds each copy to here: the largest page came to 2374 of the usual 2304, and 24 copies at this limit fit in the server's memory
# The captures a pass is scored against, where the owner has put newer ones than the repository's: a .tar.gz by the repository's paths. They hold the words of saved pages, so they stay on this server.
RECORDS = os.path.join(HOME, 'fleet-records.tar.gz')
# The end of a pass is its own process's to write: systemd forgets a unit that has ended.
RUN = 'foresay-loop "$@" > "$RUN/log" 2>&1; echo $? > "$RUN/ended"'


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
    lay_records(os.path.join(folder, 'repo'))
    subprocess.run(['systemd-run', '--user', '--quiet', '--collect', f'--unit=foresay-pass-{name}', f'--setenv=RUN={folder}', f'--setenv=FORESAY_REPO={folder}/repo', f'--setenv=COPY_LIMIT_MIB={COPY_LIMIT_MIB}', '--',
                    'sh', '-c', RUN, 'sh', os.path.join(OUT, name), *asked, '--pass', name, '--primary-only', '--record', '--wait', WAIT], check=True, env={**os.environ, 'XDG_RUNTIME_DIR': f'/run/user/{os.getuid()}'})
    print(json.dumps(state(name)))


def lay_records(repo):
    """Puts the owner's captures in place of the repository's. A set's `host-records.json` names captures to take before those of its archive, so it goes."""
    if not os.path.isfile(RECORDS): return
    with tarfile.open(RECORDS) as records:
        records.extractall(repo)
        folders = {os.path.dirname(name) for name in records.getnames()}
    for folder in folders:
        older = os.path.join(repo, folder, 'host-records.json')
        if os.path.isfile(older): os.remove(older)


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


if __name__ == '__main__': main(shlex.split(os.environ.get('SSH_ORIGINAL_COMMAND', '')))
