"""Fixed guest maintenance steps, independent of script and portable lab versions."""
import json

import guest_tasks


def _task(name, module, options, **settings):
    return {'name':name, module:options, **settings}


def _report(**values):
    return _task('Summarise updates','ansible.builtin.set_fact',dict(proxmate_update_result=values))


def windows(install, reboot):
    categories=['SecurityUpdates','CriticalUpdates']
    steps=[]
    if install:
        steps.append(_task('Install security and critical updates','ansible.windows.win_updates',
                           dict(category_names=categories,state='installed',reboot=reboot,reboot_timeout=1200),
                           register='pm_install'))
    steps.append(_task('Search for pending security and critical updates','ansible.windows.win_updates',
                       dict(category_names=categories,state='searched',reboot=False),register='pm_scan'))
    steps.append(_report(available='{{ pm_scan.found_update_count }}',
                         changed='{{ pm_install.changed }}' if install else False,
                         rebooted='{{ pm_install.rebooted }}' if install else False,
                         reboot_required=('{{ pm_scan.reboot_required or pm_install.reboot_required }}'
                                          if install else '{{ pm_scan.reboot_required }}')))
    return steps


APT = "ansible_facts['os_family'] == 'Debian'"
DNF = "ansible_facts['os_family'] == 'RedHat'"


def _command(name, argv, register, family, **params):
    return _task(name,'ansible.builtin.command',dict(argv=argv),register=register,when=family,
                 environment={'LC_ALL':'C'},changed_when=False,**params)


def reboot_status():
    # A missing DNF plug-in can also return 1. Never interpret an error as permission to reboot.
    return [
        _task('Read reboot marker','ansible.builtin.stat',dict(path='/run/reboot-required'),
              when=APT,register='pm_marker'),
        _command('Read DNF reboot hint',['dnf','needs-restarting','-r'],'pm_hint',DNF,failed_when=False),
        _task('Check reboot signal','ansible.builtin.set_fact',dict(pm_reboot_required=(
            "{{ pm_marker.stat.exists if "+APT+" else (false if pm_hint.rc == 0 else "
            "(true if pm_hint.rc == 1 and 'reboot is required' in (pm_hint.stdout | lower) else none)) }}")))
    ]


def linux(install, reboot):
    steps=[
        _task('Require a supported package manager','ansible.builtin.assert',
              {'that':["("+APT+" and ansible_facts['pkg_mgr'] == 'apt') or "
                       "("+DNF+" and ansible_facts['pkg_mgr'] in ['dnf', 'dnf5'])"]}),
        _command('Refresh APT metadata',['apt-get','-q','-o','APT::Update::Error-Mode=any','update'],'pm_metadata',APT)
    ]
    if install:
        steps.extend([
            # Minimal Debian guests often lack python3-apt. Use APT directly with a fixed
            # argument list and retain local configuration files without installing helpers.
            _task('Upgrade without removing packages','ansible.builtin.command',
                  dict(argv=['apt-get','-y','--no-remove','-o','DPkg::Lock::Timeout=120',
                             '-o','Dpkg::Options::=--force-confdef','-o','Dpkg::Options::=--force-confold',
                             'dist-upgrade']),
                  environment=dict(LC_ALL='C',DEBIAN_FRONTEND='noninteractive'),
                  changed_when="pm_deb.stdout is search('[1-9][0-9]* (upgraded,|newly installed,)')",
                  register='pm_deb',when=APT),
            _task('Upgrade installed RPM packages','ansible.builtin.dnf',
                  dict(name='*',state='latest',update_only=True,update_cache=True,lock_timeout=120),
                  register='pm_rpm',when=DNF)
        ])
        if reboot:
            steps.extend(reboot_status())
            steps.append(_task('Restart only on a positive reboot signal','ansible.builtin.reboot',
                               dict(reboot_timeout=900),when='pm_reboot_required is true',register='pm_restart'))
    steps.extend([
        _command('Simulate remaining APT upgrades',['apt-get','-s','dist-upgrade'],'pm_apt',APT),
        _command('List remaining DNF upgrades',['dnf','-q','--refresh','repoquery','--upgrades','--latest-limit=1'],
                 'pm_dnf',DNF),
        *reboot_status(),
        _report(available="{{ (pm_apt.stdout_lines | select('match', '^Inst ') | list | length) if "+APT+
                          " else (pm_dnf.stdout_lines | reject('equalto', '') | unique | list | length) }}",
                changed='{{ pm_deb.changed or pm_rpm.changed }}' if install else False,
                rebooted='{{ pm_restart.rebooted | default(false) }}' if install and reboot else False,
                reboot_required='{{ pm_reboot_required }}')
    ])
    return steps


def summary(raw):
    try:
        data=json.loads(raw)
    except (ValueError,TypeError,RecursionError):
        data=None
    if (not isinstance(data,dict) or set(data)!={'available','changed','rebooted','reboot_required'}
            or type(data['available']) is not int or not 0<=data['available']<=1000000
            or type(data['changed']) is not bool or type(data['rebooted']) is not bool
            or data['reboot_required'] is not None and type(data['reboot_required']) is not bool):
        raise ValueError('Guest update summary unavailable. Check the guest before trying again.')
    return data


def run(binding, credential, *, install, reboot, log):
    build = windows if binding['platform']=='windows' else linux
    steps=build(install,reboot)
    raw=guest_tasks.run_guest(binding,credential,steps,log,capture_updates=True)
    return summary(raw)
