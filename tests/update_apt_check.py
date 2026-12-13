"""Offline integration test, using only a temporary APT source and a private dpkg root."""
import gzip
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

import yaml

sys.path.insert(0,'/app')
import guest_tasks
import update_tasks


def prepare(root):
    tree=root/'rootfs'
    db=tree/'var/lib/dpkg'
    for folder in ('var/lib/dpkg/info','var/lib/dpkg/updates','var/lib/dpkg/triggers',
                   'var/lib/apt/lists/partial','var/cache/apt/archives/partial','var/log/apt',
                   'etc/apt/sources.list.d','etc/apt/apt.conf.d'):
        (tree/folder).mkdir(parents=True)
    (db/'status').touch()
    config=root/'private.conf'
    config.write_text(f'''Dir "{tree}";
Dir::Bin::Methods "/usr/lib/apt/methods";
Dir::Bin::Solvers "/usr/lib/apt/solvers";
Dir::Bin::dpkg "/usr/bin/dpkg";
Dir::State::status "{db}/status";
DPkg::Options {{ "--root={tree}"; "--force-not-root"; "--log={tree}/var/log/dpkg.log"; }};
''')
    src=root/'src'
    (src/'DEBIAN').mkdir(parents=True)
    (src/'usr/share/fixture').mkdir(parents=True)
    packages=root/'packages'
    packages.mkdir()
    for version in ('1','2'):
        metadata=f'''Package: proxmate-fixture
Version: {version}
Architecture: all
Maintainer: Fixture <fixture@example.test>
Description: Local counter test
'''
        (src/'DEBIAN/control').write_text(metadata)
        (src/'usr/share/fixture/version').write_text(version)
        archive=(root if version=='1' else packages)/f'fixture-{version}.deb'
        subprocess.run(['dpkg-deb','--root-owner-group','--build',src,archive],check=True,stdout=subprocess.DEVNULL)
        if version=='1':
            subprocess.run(['dpkg','--root='+str(tree),'--force-not-root','--log='+str(tree/'var/log/dpkg.log'),
                            '-i',archive],check=True,stdout=subprocess.DEVNULL)
    blob=archive.read_bytes()
    index=metadata+f'Filename: ./{archive.name}\nSize: {len(blob)}\nSHA256: {hashlib.sha256(blob).hexdigest()}\n\n'
    (packages/'Packages').write_text(index)
    (packages/'Packages.gz').write_bytes(gzip.compress(index.encode()))
    (tree/'etc/apt/sources.list.d/fixture.sources').write_text(
        f'Types: deb\nURIs: {packages.as_uri()}\nSuites: ./\nTrusted: yes\n')
    return config,tree/'usr/share/fixture/version'


def exercise(root):
    config,version=prepare(root)
    runner=subprocess.run

    def offline(args,**kwargs):
        # Only replace the SSH inventory and APT directories. Preserve the production
        # package commands, gathered facts, private output and Ansible result handling.
        playbook,inventory=Path(args[-1]),Path(args[-2])
        play,=yaml.safe_load(playbook.read_text())
        assert play['no_log'] and not play['become']
        assert all('ansible.builtin.reboot' not in task for task in play['tasks'])
        inventory.write_text(yaml.safe_dump({'all':{'children':{'proxmate_guests':{'hosts':{
            'guest':{'ansible_connection':'local','ansible_python_interpreter':sys.executable}
        }}}}}))
        play['environment']={'APT_CONFIG':str(config)}
        playbook.write_text(yaml.safe_dump([play]))
        return runner(args,**kwargs)

    with patch.object(guest_tasks,'known_host',return_value='fixture'),patch.object(subprocess,'run',offline):
        for install,available,changed,expected in [(False,1,False,'1'),(True,0,True,'2'),(False,0,False,'2'),(True,0,False,'2')]:
            result=update_tasks.run(dict(host='192.0.2.1',port=22,platform='linux',become=False),
                                    dict(username='fixture'),install=install,reboot=False,log=print)
            assert result['changed']==changed and result['available']==available and not result['rebooted'], result
            assert version.read_text()==expected
            print(f'APT {"install" if install else "check"} · version {expected} · {available} pending · changed={changed}')


if __name__=='__main__':
    if (not Path('/.dockerenv').exists() or os.geteuid()==0 or set(os.listdir('/sys/class/net'))!={'lo'}):
        raise SystemExit('Run in the unprivileged Proxmate Docker image with --network none.')
    with tempfile.TemporaryDirectory(prefix='proxmate-apt-') as folder:
        exercise(Path(folder))
