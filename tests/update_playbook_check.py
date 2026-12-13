"""Offline controller exercise for the pinned image. No connection, package change or reboot."""
from pathlib import Path
import subprocess
import sys
from unittest.mock import patch

import yaml

sys.path.insert(0,'/app')
import guest_tasks
import update_tasks


def exercise(family, install, reboot, signal):
    """Use the real inventory writer, no_log play, conditions, filters and private report writer.
    Replace only remote modules. Unrecognised modules fail before the playbook can run.
    """
    platform='windows' if family=='Windows' else 'linux'
    run=subprocess.run
    def offline(args,**kwargs):
        assert kwargs['stdout']==kwargs['stderr']==subprocess.DEVNULL
        playbook=Path(args[-1])
        inventory=Path(args[-2])
        play,=yaml.safe_load(playbook.read_text())
        assert play['no_log'] and all(t.get('no_log') for t in play['tasks'])
        inventory.write_text(yaml.safe_dump({'all':{'children':{'proxmate_guests':{'hosts':{
            'guest':{'ansible_connection':'local','ansible_python_interpreter':sys.executable}
        }}}}}))
        play.update(become=False,gather_facts=False)
        tasks=play['tasks']
        play['tasks']=[{'ansible.builtin.set_fact':{'ansible_facts':{
            'os_family':family, 'pkg_mgr':'apt' if family=='Debian' else 'dnf'}}}]
        for task in tasks:
            module,=[key for key in task if key.startswith('ansible.')]
            params=task[module]
            if module in ('ansible.builtin.assert','ansible.builtin.set_fact'):
                play['tasks'].append(task)
                continue
            if module=='ansible.builtin.copy':
                assert params['dest']==str(playbook.parent/'updates.json')
                assert task['delegate_to']=='localhost' and not task['become']
                play['tasks'].append(task)
                continue
            variable=task['register']
            if module=='ansible.windows.win_updates':
                result=dict(found_update_count=2,rebooted=bool(params['reboot'] and signal),
                            reboot_required=bool(signal and not reboot),changed=params['state']=='installed')
            elif module=='ansible.builtin.command':
                result={'pm_apt':dict(stdout_lines=['Reading packages','Inst zlib','Inst kernel','Conf kernel']),
                        'pm_deb':dict(changed=True),
                        'pm_metadata':dict(rc=0),
                        'pm_dnf':dict(stdout_lines=['a.x86_64','a.x86_64','b.noarch']),
                        'pm_hint':dict(rc=0 if signal is False else 1,
                                       stdout='Reboot is required to fully utilize these updates.' if signal and not reboot
                                       else 'No such command' if signal is None else 'No reboot needed') }[variable]
                if reboot and signal: result['rc']=0
            elif module=='ansible.builtin.stat':
                result=dict(stat=dict(exists=bool(signal and (not reboot or variable not in seen))))
            elif module=='ansible.builtin.reboot':
                result=dict(rebooted=True)
            else:
                assert module=='ansible.builtin.dnf',module
                result=dict(changed=True)
            seen.add(variable)
            expected=task.get('when')
            if expected in (update_tasks.APT,update_tasks.DNF):
                if (expected==update_tasks.APT)!=(family=='Debian'):
                    result=dict(changed=False,skipped=True)
                expected=None
            step={'ansible.builtin.set_fact':{variable:result}}
            if expected: step['when']=expected
            play['tasks'].append(step)
        playbook.write_text(yaml.safe_dump([play],sort_keys=False))
        return run(args,**kwargs)
    seen=set()
    with patch.object(guest_tasks,'known_host',return_value='fixture'),patch.object(subprocess,'run',offline):
        actual=update_tasks.run(dict(host='192.0.2.1',port=22,platform=platform,verify_tls=True),
                                dict(username='fixture',password='fixture'),install=install,reboot=reboot,
                                log=lambda _:None)
    assert actual==dict(available=2,changed=install,rebooted=bool(signal and reboot),
                        reboot_required=False if signal and reboot else signal),actual


if __name__=='__main__':
    for case in [('Debian',False,False,True),('Debian',True,True,True),
                 ('RedHat',True,False,True),('RedHat',True,True,None),
                 ('Windows',False,False,False),('Windows',True,True,True)]:
        exercise(*case)
        print('OK',case)
