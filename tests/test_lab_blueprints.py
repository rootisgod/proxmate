"""Each gallery item must be portable and pass a real build review with fresh local inputs."""
import base64
from types import SimpleNamespace

import debian_build
import lab_pack
import operations
import rocky_build
from test_api import service
from test_simple_flow import simple_lab

BASE = '/api/simple/labs/'


def test_lab_blueprints_round_trip_and_review_on_clean_dashboard(simple_lab, tmp_path, monkeypatch):
    _, source, headers, _ = simple_lab
    assert source.get(BASE+'blueprints').status_code == 401
    catalog = source.get(BASE+'blueprints', headers=headers).json
    assert len({item['id'] for item in catalog}) == len(catalog) >= 12
    assert not source.get(BASE+'packs', headers=headers).json
    archives = {}
    for item in catalog:
        saved = source.post(BASE+'packs', json=item['design'], headers=headers)
        assert saved.status_code == 201, (item['id'], saved.json)
        data = source.get(BASE+'packs/'+saved.json['id']+'/export', headers=headers).data
        manifest, files = lab_pack.read_pack(data)
        assert manifest['version'] == 1
        assert set(lab_pack.ordered_vms(manifest)) == {m['key'] for m in item['design']['machines']}
        for m in item['design']['machines']:
            assert m['source']['kind'] in ('iso', 'cloud')
            assert manifest['machines'][m['key']]['settings'] == m['settings']
        archives[item['id']] = base64.b64encode(data).decode()
    assert not source.get('/api/jobs', headers=headers).json

    folder = tmp_path / 'other'
    folder.mkdir()
    from test_simple_flow import simple_lab as setup
    app, client, auth, inv = setup.__wrapped__(service.__wrapped__(folder, monkeypatch), monkeypatch)
    sources = {'windows':'local:iso/server.iso', 'debian':'local:iso/debian-13.7.0-amd64-netinst.iso',
               'rocky':'local:iso/Rocky-10.3-x86_64-dvd1.iso'}
    inv['details']['lab']['isos'].extend(dict(volid=sources[os]) for os in ('debian','rocky'))
    monkeypatch.setattr(debian_build, 'inspect', lambda *a: dict(release='Debian 13.7', identity='debian'))
    monkeypatch.setattr(rocky_build, 'inspect', lambda *a: dict(release='Rocky Linux 10.3', identity='rocky',
                        label='Rocky-10-3-x86_64-dvd', kind='dvd', version='10.3'))
    monkeypatch.setattr(operations, 'Proxmox', lambda: SimpleNamespace(
        call=lambda *args: {'cpuinfo':{'flags':' '.join(rocky_build.V3_FLAGS)}}))
    for key, archive in archives.items():
        imported = client.post(BASE+'import', json=dict(archive=archive), headers=auth)
        assert imported.status_code == 200, (key, imported.json)
        pack = imported.json
        bindings, secrets = {}, {}
        for m in pack['machines']:
            role = m['key']
            if m['os'] == 'windows':
                bindings[role] = dict(source=sources['windows'], edition=7, edition_identity='media-v1')
                if m.get('dns_sources'):
                    bindings[role]['dns_from'] = 'dc01'
                secrets[role] = dict(password='Other-Windows#123!',inputs={
                    p['key']: 'Other-Input#456!' for p in m.get('secret_inputs', [])})
            elif m['os'] in sources:
                bindings[role] = dict(source=sources[m['os']])
        reviewed = client.post(BASE+'plan', json=dict(pack_id=pack['id'],bindings=bindings,secrets=secrets), headers=auth)
        assert reviewed.status_code == 200, (key, reviewed.json)
        assert len(reviewed.json['machines']) == len(pack['machines'])
        assert 'Other-' not in reviewed.get_data(as_text=True)
    assert not app.manager.all('tasks') and not app.manager.all('credentials')
    assert not client.get('/api/jobs', headers=auth).json
