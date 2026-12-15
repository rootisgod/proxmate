"""Ownership evidence for a reset point requested before the VM IDs exist."""
import re
from urllib.parse import quote

from werkzeug.exceptions import Conflict

import lab_checkpoints
import vm_hardware
import vm_snapshots
from vm_config import config_identity, lab_machine_identity, vm_path


def hardware(config, source):
    """Expect only the specific setup-media edits performed by finish_build."""
    expected = dict(config)
    if source.get('boot_volume') and source.get('installer_volume'):
        expected.pop('ide2', None)
        expected.pop('sata1', None)
        expected['boot'] = 'order=scsi0'
    elif source.get('setup_slot') and source.get('setup_volume'):
        expected[source['setup_slot']] = 'none,media=cdrom'
    return config_identity(expected)


def evidence(manager, roles):
    result = {}
    for role in roles:
        build = manager.get('builds',role['job_id'])
        if not build.get('bootstrap_verified') or not build.get('baseline_hardware'):
            raise Conflict('No verified initial configuration. Save a checkpoint manually after inspecting the lab.')
        result[role['job_id']] = dict(hardware=build['baseline_hardware'],
                                      volume=build.get('source',{}).get('answer_volume'))
    return result


def verify(client, role, cfg, proof):
    if config_identity(cfg)!=proof['hardware']:
        raise Conflict('A machine changed during installation. Check the hardware and save a checkpoint manually.')
    if any(s['name']!='current' for s in vm_snapshots.inventory(client,role)):
        raise Conflict('Snapshots already exist. Review them before saving a new checkpoint.')
    volume=proof['volume']
    if volume:
        match=re.fullmatch(r'[A-Za-z0-9_.-]+:iso/proxmate-unattend-'+str(role['vmid'])+r'-[a-f0-9]{32}\.iso',volume)
        drive=cfg.get('sata1','')
        if (not match or not cfg.get('digest') or drive.split(',')[0]!=volume
                or vm_hardware.options(drive).get('media')!='cdrom'):
            raise Conflict('Windows answer media changed. Inspect the guest and use Finish setup manually.')
        cfg=without_answer(cfg)
    lab_checkpoints.check_config(cfg)


def without_answer(cfg):
    return {k:v for k,v in cfg.items() if k!='sata1'}


def finish_setup(client, target, cfg, volume, log):
    """Only the reviewed lab's exact generated answer ISO, while all VMs are stopped."""
    base, node = vm_path(target),target['node']
    task = client.call('PUT',base+'/config',delete='sata1',digest=cfg['digest'])
    # PUT config can finish synchronously. Always verify the resulting configuration.
    if task is not None:
        vm_snapshots.wait(client,target,task,log)
    current = client.call('GET',base+'/config')
    if (lab_machine_identity(current)!=target['machine'] or current.get('lock')
            or config_identity(current)!=config_identity(without_answer(cfg))
            or any(str(v).split(',')[0]==volume for v in current.values())):
        raise Conflict('Could not verify ejection of the generated answer ISO. Check the VM and ISO storage.')
    lab_checkpoints.check_config(current)
    task = client.call('DELETE',f"nodes/{node}/storage/{volume.split(':')[0]}/content/{quote(volume,safe='')}")
    if task is not None:
        vm_snapshots.wait(client,target,task,log)
    log(f"Removed the generated Windows answer ISO for VM {target['vmid']}.")
    return current
