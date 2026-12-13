"""Build only allowlisted Proxmox changes and explain exactly what was selected."""
import re

import vm_hardware as hw
from vm_config import json_digest

FIELDS = {
    'settings': {'name','description','tags','onboot'},
    'network': {'slot','bridge','vlan','connected'},
    'boot-order': {'order'},
    'media': {'slot','iso'},
    'add-disk': {'slot','storage','size_gib'},
    'expand-disk': {'slot','size_gib'},
}
GIB = 1024**3


def change(label, before, after):
    return dict(label=label, before=str(before), after=str(after))


def settings(resources, target, config, fields):
    values, rows, notes, remove = {}, [], [], []
    for key, value in fields.items():
        if key == 'name':
            if not isinstance(value,str) or not re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?',value):
                raise ValueError('Use a VM name with up to 63 letters, digits or internal hyphens.')
            if any(g.get('vmid') not in (None,target['vmid']) and str(g.get('name','')).lower()==value.lower() for g in resources):
                raise ValueError('Another guest already has that name.')
            notes.append('This changes the Proxmox name only. The guest hostname, DNS and domain membership stay the same.')
        if key == 'onboot':
            if type(value) is not bool:
                raise ValueError('Choose whether to start this VM when its host boots.')
            value = int(value)
        if key == 'tags':
            if (not isinstance(value,list) or len(value)>50 or len(set(str(v) for v in value))!=len(value)
                    or any(not isinstance(tag,str) or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.+-]{0,62}',tag) for tag in value)):
                raise ValueError('Use distinct tags of up to 63 letters, numbers, dots, underscores, pluses or dashes.')
            value = ';'.join(value)
        if key == 'description' and (not isinstance(value,str) or len(value)>8192 or '\0' in value):
            raise ValueError('Use up to 8,192 characters for the description.')
        previous = config.get(key,0 if key=='onboot' else '')
        if str(previous) == str(value):
            continue
        if value == '':
            remove.append(key)
        else:
            values[key] = value
        label = {'name':'VM name','description':'Notes','tags':'Tags','onboot':'Start with host'}[key]
        if key=='onboot':
            rows.append(change(label,'Yes' if hw.enabled(previous) else 'No','Yes' if value else 'No'))
        else:
            rows.append(change(label,previous or 'None',value or 'None'))
    if remove:
        values['delete'] = ','.join(sorted(remove))
    if not rows:
        raise ValueError('There are no changes to save.')
    return values, rows, notes


def network(client, node, config, fields):
    slot = fields['slot']
    if not hw.NIC.fullmatch(slot) or slot not in config:
        raise ValueError('Choose an attached network adapter.')
    current = hw.network(slot,config[slot])
    if not current['mac'] or current['trunks']:
        raise ValueError('Use Proxmox for adapters with VLAN trunks or without a MAC address.')
    bridge, tag, connected = fields['bridge'], fields['vlan'], fields['connected']
    if not isinstance(bridge,str) or not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}',bridge):
        raise ValueError('Choose a bridge on this node.')
    if bridge!=current['bridge']:
        choices = client.call('GET',f'nodes/{node}/network')
        if not any(entry.get('iface')==bridge and entry.get('type') in ('bridge','OVSBridge') and
                   hw.enabled(entry.get('active',1)) for entry in choices):
            raise ValueError('The selected bridge is unavailable on this node.')
    if type(connected) is not bool or tag is not None and (type(tag) is not int or not 1<=tag<=4094):
        raise ValueError('Choose a link state and a VLAN from 1 to 4094, or leave the VLAN blank.')
    parts = [part for part in config[slot].split(',') if part.partition('=')[0] not in ('bridge','tag','link_down')]
    parts.append('bridge='+bridge)
    if tag is not None:
        parts.append('tag='+str(tag))
    if not connected:
        parts.append('link_down=1')
    rows = [change(slot+' · '+label,before,after) for label,before,after in (
        ('Bridge',current['bridge'] or 'None',bridge),
        ('VLAN',current['vlan'] or 'Untagged',str(tag) if tag else 'Untagged'),
        ('Link','Connected' if current['connected'] else 'Disconnected','Connected' if connected else 'Disconnected'))
        if before!=after]
    if not rows:
        raise ValueError('Choose a different bridge, VLAN or link state.')
    return {slot:','.join(parts)},rows,['Network access can drop immediately. Use the browser console to check the guest.']


def iso(client, node, volume):
    if not isinstance(volume,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,62}:iso/[A-Za-z0-9_.+ -]+\.iso',volume,re.I):
        raise ValueError('Choose an ISO from this node’s media library.')
    if any(prefix in volume for prefix in hw.GENERATED):
        raise ValueError('Generated setup media belongs to its original build.')
    storage = volume.split(':',1)[0]
    rows = client.call('GET',f'nodes/{node}/storage/{storage}/content',content='iso')
    selected = next((r for r in rows if r.get('volid')==volume),None)
    if not selected:
        raise ValueError('The selected ISO is no longer available on this node.')
    return json_digest({k:selected.get(k) for k in ('volid','size','ctime','format')})


def edit(client, resources, target, config, operation, fields):
    expected = FIELDS[operation]
    if (not isinstance(fields,dict) or not fields or set(fields)-expected
            or operation!='settings' and set(fields)!=expected):
        raise ValueError('Check the settings for this operation and review again.')
    if not config.get('digest'):
        raise ValueError('Cannot verify the Proxmox configuration revision.')
    slot = fields.get('slot','')
    if not isinstance(slot,str):
        raise ValueError('Choose a valid device slot.')
    node = target['node']
    hardware = hw.summary(config)
    previous = next((d for d in hardware['drives'] if d['slot']==slot),None)
    asset = None
    if operation=='settings':
        values, rows, notes = settings(resources,target,config,fields)
    elif operation=='network':
        values, rows, notes = network(client,node,config,fields)
    elif operation=='boot-order':
        order = fields['order']
        if (not isinstance(order,list) or not order or any(item not in hardware['bootable'] for item in order)
                or len(set(order))!=len(order)):
            raise ValueError('Choose at least one attached boot device, with each device listed once.')
        if order==hardware['boot_order']:
            raise ValueError('The boot order is already set.')
        values = {'boot':'order='+';'.join(order)}
        rows = [change('Boot order',' → '.join(hardware['boot_order']) or 'Default',' → '.join(order))]
        notes = ['The VM will try these devices in order at the next boot. Unlisted devices are excluded from boot.']
    elif operation=='media':
        volume = fields['iso']
        if previous and (previous['kind']!='cdrom' or previous['managed']):
            raise ValueError('Choose a regular CD/DVD drive. Setup and cloud-init media are managed by the build.')
        if not previous and (slot not in hardware['optical_slots'] or not volume):
            raise ValueError('Choose a free CD/DVD slot for this ISO.')
        if volume is not None:
            asset = iso(client,node,volume)
        if previous and previous['volume']==(volume or 'none'):
            raise ValueError('The CD/DVD drive already has this setting.')
        extra = [p for p in str(config.get(slot,'')).split(',')[1:] if p.partition('=')[0] not in ('file','media','size')]
        values = {slot:','.join([volume or 'none','media=cdrom',*extra])}
        rows = [change(slot+' · CD/DVD',previous['volume'] if previous else 'New drive',volume or 'Ejected')]
        notes = ['Changing the media leaves the ISO file in storage. Check boot order before restarting.']
    else:
        size = fields['size_gib']
        if type(size) is not int or not 1<=size<=65536:
            raise ValueError('Choose a whole size between 1 and 65,536 GiB.')
        if operation=='add-disk':
            storage = fields['storage']
            if slot not in hardware['disk_slots'] or not isinstance(storage,str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}',storage):
                raise ValueError('Choose a free disk slot and storage.')
            stores = client.call('GET',f'nodes/{node}/storage',content='images',enabled=1)
            store = next((s for s in stores if s.get('storage')==storage and hw.enabled(s.get('active'))
                          and 'images' in s.get('content','').split(',')),None)
            if not store or (store.get('avail') is not None and store['avail']<size*GIB):
                raise ValueError('Choose active disk storage with enough free space.')
            values = {slot:f'{storage}:{size}'}
            rows = [change(slot,'Empty',f'{size} GiB on {storage}')]
            notes = ['This adds a blank virtual disk. Initialize and format the new disk inside the guest after startup.']
        else:
            if (not previous or previous['kind']!='disk' or not previous['size'] or previous['volume'].startswith('/')
                    or size*GIB<=previous['size']):
                raise ValueError('Choose an attached disk with a known size and a larger final capacity. Shrinking is unavailable.')
            values = {'disk':slot,'size':str(size)+'G'}
            rows = [change(slot, f"{previous['size']/GIB:g} GiB", f'{size} GiB')]
            notes = ['Expansion cannot be undone here. Extend the partition and filesystem inside the guest to use the extra space.']
    return dict(values=values, changes=rows, notes=notes, asset=asset)
