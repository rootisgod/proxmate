"""QEMU hardware as shown in the workspace. Never expose the raw guest config."""
import math
import re

from vm_config import config_identity, stable_identity, vm_path

DISK = re.compile(r'(?:scsi|ide|sata|virtio)\d+')
AUXILIARY = re.compile(r'(?:efidisk|tpmstate|unused)\d+')
NIC = re.compile(r'net\d+')
GENERATED = ('proxmate-unattend-', 'proxmate-ubuntu-', 'proxmate-debian-', 'proxmate-rocky-')
PERIODS = ('hour','day','week','month','year')
MEASURES = ('time','cpu','maxcpu','mem','maxmem','diskread','diskwrite','netin','netout')


def enabled(value):
    return str(value).lower() in ('1','true','yes','on')


def size_bytes(value):
    match = re.fullmatch(r'(\d+(?:\.\d+)?)([KMGTPE]?)', str(value or '').upper())
    if match:
        return int(float(match[1]) * 1024 ** ('','K','M','G','T','P','E').index(match[2]))
    return None


def options(value):
    return dict(part.split('=',1) for part in str(value).split(',') if '=' in part)


def network(slot, value):
    props = options(value)
    mac = re.search(r'(?i)(?:^|=)((?:[a-f0-9]{2}:){5}[a-f0-9]{2})(?:,|$)', str(value))
    return dict(slot=slot, model=props.get('model', str(value).split(',')[0].split('=')[0]),
                mac=mac[1].upper() if mac else '', bridge=props.get('bridge',''), vlan=props.get('tag',''),
                trunks=props.get('trunks',''), connected=not enabled(props.get('link_down')),
                firewall=enabled(props.get('firewall')))


def drives(config):
    for slot, value in sorted(config.items()):
        if not DISK.fullmatch(slot) and not AUXILIARY.fullmatch(slot):
            continue
        props = options(value)
        volume = props.get('file', str(value).split(',')[0])
        kind = ('unused' if slot.startswith('unused') else 'system' if AUXILIARY.fullmatch(slot)
                else 'cloud-init' if 'cloudinit' in volume.lower()
                else 'cdrom' if props.get('media') == 'cdrom' else 'disk')
        generated = any(prefix in volume for prefix in GENERATED)
        yield dict(slot=slot, kind=kind, volume=volume, size=size_bytes(props.get('size')),
                   managed=generated or kind=='cloud-init', backup=props.get('backup') != '0')


def summary(config):
    devices = list(drives(config))
    networks = [network(k, v) for k, v in sorted(config.items()) if NIC.fullmatch(k)]
    bootable = [d['slot'] for d in devices if d['kind'] in ('disk','cdrom')] + [n['slot'] for n in networks]
    boot = str(config.get('boot',''))
    order = options(boot).get('order','').split(';') if 'order=' in boot else []
    tags = list(filter(None, re.split(r'[ ,;]+', str(config.get('tags','')))))
    return dict(revision=config_identity(config), description=config.get('description',''), tags=tags,
                onboot=enabled(config.get('onboot')), protected=enabled(config.get('protection')),
                locked=bool(config.get('lock')), bios=config.get('bios','seabios'), cpu=config.get('cpu','Default'),
                sockets=config.get('sockets',1), agent_enabled=enabled(str(config.get('agent','')).split(',')[0].removeprefix('enabled=')),
                drives=devices, networks=networks, boot_order=order, bootable=bootable,
                optical_slots=[s for s in ('ide2','ide0','ide1','ide3',*(f'sata{i}' for i in range(6))) if s not in config],
                disk_slots=[f'{bus}{n}' for bus, count in (('scsi',31),('sata',6),('virtio',16))
                            for n in range(count) if f'{bus}{n}' not in config])


def metrics(client, target, identity, timeframe):
    if timeframe not in PERIODS:
        raise ValueError('Choose an hour, day, week, month or year of performance data.')
    path = vm_path(target)
    def verify():
        config = client.call('GET',path+'/config')
        if config.get('template') or not identity or identity != stable_identity(config):
            raise ValueError('The machine changed. Refresh its details.')
    verify()
    rows = client.call('GET',path+'/rrddata', timeframe=timeframe, cf='AVERAGE')
    verify()
    # Missing samples are gaps, never zero measurements.
    def sample(value):
        return value if type(value) in (float,int) and math.isfinite(value) and value >= 0 else None
    points = [{key:sample(row.get(key)) for key in MEASURES}
              for row in rows if sample(row.get('time')) is not None]
    return dict(timeframe=timeframe, samples=sorted(points,key=lambda row:row['time']))
