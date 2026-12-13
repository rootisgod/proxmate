"""Exercise the browser upload, publisher boundary, review and storage worker."""
import copy
from email import policy
from email.parser import BytesParser
import hashlib
import threading
import time
from types import SimpleNamespace
from urllib.parse import unquote

import pytest

import iso_downloads
import iso_staging
import operations
from test_api import service


BASE = '/api/simple/media/'
IMAGE = b'\0'*32769+b'CD001'+bytes(range(256))*10
SHA = hashlib.sha256(IMAGE).hexdigest()
SOURCE = 'local:iso/system.iso'


@pytest.fixture
def iso_lab(service,monkeypatch):
    app,c=service
    headers={'Authorization':'Bearer '+app.API_TOKEN}
    pve=SimpleNamespace(files=[dict(volid=SOURCE,size=len(IMAGE),ctime=100)], writes=[], audit=True,
                        attached=False, snap=False, live=False, fail=False, sent=[])
    pve.resources=lambda:[dict(type='qemu',node='lab',vmid=101,status='running',name='demo')]
    def call(method,endpoint,**args):
        path=endpoint
        if method=='DELETE':
            assert args=={} and path.startswith('nodes/lab/storage/local/content/')
            pve.writes.append(path)
            pve.files[:]=[v for v in pve.files if v['volid']!=unquote(path.split('/')[-1])]
            return 'UPID:deletion'
        assert method=='GET'
        if path=='nodes':return [dict(node='lab',status='online')]
        if path=='access/permissions':
            assert args==dict(path='/vms')
            return {'/vms':{'VM.Audit':int(pve.audit)}}
        if path=='nodes/lab/storage':return [dict(storage='local',active=1,content='iso',avail=200*1024**3)]
        if path=='nodes/lab/storage/local/content':return copy.deepcopy(pve.files)
        if path.endswith('/snapshot'):return [dict(name='current'),dict(name='first',snaptime=8)]
        if path.endswith('/config'):
            if pve.fail:raise RuntimeError('sensitive upstream detail')
            present=pve.snap if '/snapshot/' in path else pve.live if args.get('current') else pve.attached
            return dict(name='demo',ide2=(SOURCE if present else 'none')+',media=cdrom')
        raise AssertionError(path)
    def publish(url,data,headers,**kwargs):
        assert not kwargs['allow_redirects'] and url.endswith('/nodes/lab/storage/local/upload')
        raw=b''.join(iter(lambda:data.read(16384),b''))
        msg=BytesParser(policy=policy.default).parsebytes(('Content-Type: '+headers['Content-Type']+'\r\n\r\n').encode()+raw)
        parts=list(msg.iter_parts())
        assert parts[0].get_payload()=='iso'
        name=parts[1].get_filename()
        image=parts[1].get_payload(decode=True)
        pve.sent.append((name,image))
        pve.files.append(dict(volid='local:iso/'+name,ctime=1234,size=len(image)))
        return SimpleNamespace(status_code=200,json=lambda:{'data':'UPID:save'})
    pve.url='https://lab.invalid:8006'
    pve.call=call
    pve.wait=lambda *args:None
    pve.session=SimpleNamespace(close=lambda:None,post=publish)
    monkeypatch.setattr(operations,'Proxmox',lambda:pve)
    monkeypatch.setattr(operations,'local_iso_inventory',lambda:[])
    def post(part,**data):
        return c.post(BASE+part,headers=headers,json=data)
    def chunk(ident,data,offset=0):
        return c.post(BASE+'uploads/'+ident+'/chunk',headers={**headers,'X-Upload-Offset':str(offset)},
                      data=data,content_type='application/octet-stream')
    def review(operation,**data):
        return post('plan',operation=operation,node='lab',**data)
    def confirm(plan,**values):
        return post('run',plan_id=plan['id'],confirmed=True,**values)
    def run(plan,**values):
        queued=confirm(plan,**values)
        assert queued.status_code==202,queued.json
        assert app.run_next_job()
        return c.get(queued.json['url'],headers=headers).json
    yield SimpleNamespace(**locals())
    for item in app.iso_uploads.items.copy().values():
        app.iso_uploads.discard(item)


def test_upload_is_bounded_repeatable_and_writes_only_after_confirmation(iso_lab):
    d=iso_lab
    response=d.post('uploads',filename='lab server.iso',size=len(IMAGE),sha256=SHA.upper())
    assert response.status_code==201 and response.json['filename']=='lab_server.iso'
    ident=response.json['upload_id']
    path=BASE+'uploads/'+ident+'/chunk'
    assert d.c.post(path,data=IMAGE,content_type='application/octet-stream').status_code==401
    assert d.c.post(path,json={},headers=d.headers).status_code==415
    assert d.c.post(path,data=IMAGE,content_type='application/octet-stream',headers={**d.headers,'Origin':'http://untrusted.invalid'}).status_code==403
    assert d.c.post(path,data=IMAGE,content_type='application/octet-stream',headers={**d.headers,'X-Proxmate-Server':'old'}).status_code==409
    assert d.chunk(ident,b'0',9).status_code==400
    assert d.chunk(ident,IMAGE[:400]).json['offset']==400
    assert d.chunk(ident,IMAGE[:400]).json['offset']==400
    assert d.chunk(ident,b'0'*400).status_code==400
    assert d.review('upload',upload_id=ident,storage='local').status_code==400
    assert d.chunk(ident,IMAGE[400:],400).json['sha256']==SHA
    plan=d.review('upload',upload_id=ident,storage='local').json
    assert plan['volume']=='local:iso/lab_server.iso' and plan['sha256']==SHA
    assert not d.pve.sent and not d.app.run_next_job()
    assert d.post('run',plan_id=plan['id']).status_code==400
    assert d.post('run',plan_id=plan['id'],confirmed=True).status_code==202
    assert d.post('uploads/'+ident+'/cancel').status_code==400
    job=d.run(plan)
    assert job['status']=='succeeded',job['log']
    assert d.pve.sent==[('lab_server.iso',IMAGE)] and not d.app.iso_uploads.items
    assert d.confirm(plan).json['id']==job['id'] and not d.app.run_next_job()


def test_upload_validation_and_abandonment(iso_lab):
    d=iso_lab
    for name in ('../system.iso','not-iso.exe','proxmate-unattend-test.iso','/drive.iso','a.iso\\secret.iso'):
        assert d.post('uploads',filename=name,size=len(IMAGE)).status_code==400
    assert d.post('uploads',filename='system.iso',size=iso_downloads.MAX_ISO+1).status_code==400
    assert d.post('uploads',filename='system.iso',size=len(IMAGE),sha256='abc').status_code==400
    for raw in (b'A'*len(IMAGE),IMAGE):
        ident=d.post('uploads',filename='upload.iso',size=len(raw),sha256='f'*64).json['upload_id']
        assert d.chunk(ident,raw).status_code==400 and not d.app.iso_uploads.items
    first,second=[d.post('uploads',filename='test.iso',size=len(IMAGE)).json['upload_id'] for _ in range(2)]
    assert d.post('uploads',filename='third.iso',size=len(IMAGE)).status_code==400
    assert d.post('uploads/'+first+'/cancel').status_code==200
    item=d.app.iso_uploads.items[second]
    item.seen-=1801
    d.app.iso_uploads.reap()
    assert item.file.closed and not d.app.iso_uploads.items
    assert not d.pve.sent


def test_existing_name_or_new_storage_collision_never_overwrites(iso_lab):
    d=iso_lab
    for filename in ('system.iso','collision.iso'):
        ident=d.post('uploads',filename=filename,size=len(IMAGE)).json['upload_id']
        d.chunk(ident,IMAGE)
        result=d.review('upload',upload_id=ident,storage='local')
        if filename=='system.iso':
            assert result.status_code==400
            continue
        d.pve.files.append(dict(volid=result.json['volume']))
        assert d.run(result.json)['status']=='failed'
    assert not d.pve.sent


@pytest.mark.parametrize('flag',['attached','snap','live','fail','audit','replaced','active','unused'])
def test_iso_deletion_requires_complete_unused_scan_and_unchanged_file(iso_lab,flag):
    d=iso_lab
    plan=d.review('delete',source=SOURCE).json
    assert plan['confirmation']=='system.iso' and plan['dangerous']
    assert d.confirm(plan,risk_confirmed=True).status_code==400
    assert d.confirm(plan,confirmation='system.iso').status_code==400
    if flag=='replaced':d.pve.files[0]['ctime']+=1
    elif flag=='active':
        with d.app.db() as con:
            job=dict(action='simple',plan=dict(config=dict(iso=SOURCE)))
            con.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',('active','simple','running',time.time(),time.time(),d.app.encode_payload(job),''))
        assert d.confirm(plan,confirmation='system.iso',risk_confirmed=True).status_code==400
        return
    elif flag!='unused':
        setattr(d.pve,flag,flag!='audit')
        report=d.post('usage',node='lab',source=SOURCE)
        assert not report.json['can_delete'] and 'sensitive' not in report.text
        assert d.review('delete',source=SOURCE).status_code==400
    job=d.run(plan,confirmation='system.iso',risk_confirmed=True)
    assert (job['status']=='succeeded')==(flag=='unused'),job['log']
    assert bool(d.pve.writes)==(flag=='unused')
    assert 'sensitive' not in str(job)


@pytest.mark.parametrize('case',['template','incomplete','unexpected','unused'])
def test_iso_references_check_every_vm_using_scoped_readers(iso_lab,monkeypatch,case):
    d=iso_lab
    closed=[]
    class Reader:
        def __init__(self):
            self.thread=threading.get_ident()
            self.session=SimpleNamespace(close=lambda:closed.append(self.thread))
        def resources(self):
            return [dict(type='qemu',node='lab',vmid=num,status='stopped',template=num==111) for num in range(100,115)]
        def call(self,method,endpoint,**kwargs):
            assert self.thread==threading.get_ident() and method=='GET'
            path=endpoint
            if path.endswith('/111/snapshot/first/config') and case=='template':
                return dict(ide2='media=cdrom,file='+SOURCE)
            if path.endswith('/111/snapshot') and case=='incomplete':
                raise RuntimeError('private response')
            if path.endswith('/111/snapshot') and case=='unexpected':
                return {}
            return d.pve.call(method,path,**kwargs)
    monkeypatch.setattr(operations,'Proxmox',Reader)
    report=d.post('usage',node='lab',source=SOURCE)
    assert report.status_code==200 and len(closed)==3
    assert report.json['can_delete']==(case=='unused')
    assert 'private response' not in report.text and not d.pve.writes
    if case=='template':
        user,=report.json['users']
        assert user['vmid']==111 and user['template'] and user['state']=='snapshot first'


class Response:
    def __init__(self, content, redirect=None):
        self.content=content
        self.status_code=302 if redirect else 200
        self.is_redirect=bool(redirect)
        self.headers={'Location':redirect,'Content-Length':str(len(content))}
    def __enter__(self):return self
    def __exit__(self,*args):pass
    def iter_content(self,n):
        yield self.content[:n]
        if len(self.content)>n:yield self.content[n:]


@pytest.mark.parametrize('bad',[True,False])
def test_official_download_verifies_before_copy(iso_lab,monkeypatch,bad):
    d=iso_lab
    urls=[]
    name='ubuntu-24.04.4-live-server-amd64.iso'
    manifest=f"{SHA} *ubuntu-24.04-live-server-amd64.iso\n{SHA} *{name}\n"
    def get(url,**kwargs):
        assert not kwargs['allow_redirects'] and url.startswith('https://releases.ubuntu.com/24.04/')
        urls.append(url)
        return Response(manifest.encode() if url.endswith('SHA256SUMS') else IMAGE+(b'!' if bad else b''))
    monkeypatch.setattr(iso_downloads.requests,'get',get)
    assert d.review('download',source='http://192.0.2.8/path.iso',storage='local').status_code==400
    assert not urls
    plan=d.review('download',source='ubuntu-24.04',storage='local').json
    assert len(urls)==1 and plan['sha256']==SHA and plan['filename']==name
    result=d.run(plan)
    assert (result['status']=='failed')==bad
    assert d.pve.sent==([] if bad else [(name,IMAGE)])
    assert len(urls)==2


def test_pub_redirect_and_manifest_are_constrained(iso_lab,monkeypatch):
    d=iso_lab
    urls=[]
    def get(url,**kw):
        urls.append(url)
        return Response(b'',redirect='https://other.invalid/image.iso')
    monkeypatch.setattr(iso_downloads.requests,'get',get)
    assert d.review('download',source='virtio',storage='local').status_code==400
    assert len(urls)==1
    assert iso_downloads.parse('virtio','<a href="virtio-win-0.1.270.iso">file</a>')==('virtio-win-0.1.270.iso',None)
    for slug,filename in [('debian-netinst','debian-13.1.0-amd64-netinst.iso'),('rocky-minimal','Rocky-10.1-x86_64-minimal.iso')]:
        assert iso_downloads.parse(slug,f'SHA256 ({filename}) = {SHA}')[1]==SHA


def test_mounted_media_checksum_is_read_only_and_mismatch_visible(iso_lab,monkeypatch,tmp_path):
    d=iso_lab
    original=tmp_path/'manual.iso'
    original.write_bytes(IMAGE)
    monkeypatch.setenv('ISO_DIR',str(tmp_path))
    monkeypatch.setattr(operations,'local_iso_inventory',lambda:[dict(name=original.name,bytes=len(IMAGE),mtime=original.stat().st_mtime_ns)])
    source='library:manual.iso'
    assert d.review('delete',source=source).status_code==400
    for expected in ('0'*64,SHA):
        plan=d.review('checksum',source=source,sha256=expected).json
        job=d.run(plan)
        assert SHA in job['log'] and (job['status']=='succeeded')==(expected==SHA)
    assert original.read_bytes()==IMAGE and not d.pve.writes

@pytest.mark.parametrize('target,allowed',[
    ('https://laotzu.ftp.acc.umu.se/debian-cd/test.iso',True),
    ('https://laotzu.ftp.acc.umu.se/other.iso',False),
    ('https://laotzu.ftp.acc.umu.se.other.invalid/debian-cd/test.iso',False),
    ('http://laotzu.ftp.acc.umu.se/debian-cd/test.iso',False),
    ('https://ftp.acc.umu.se@third-party.invalid/debian-cd/test.iso',False),
])
def test_debian_mirror_only_for_same_release(monkeypatch,target,allowed):
    first='https://cdimage.debian.org/debian-cd/test.iso'
    calls=[]
    def get(url,**kw):
        calls.append(url)
        return Response(IMAGE,redirect=target if url==first else None)
    monkeypatch.setattr(iso_downloads.requests,'get',get)
    if allowed:
        with iso_downloads.official(first) as (_,result):
            assert result==target
    else:
        with pytest.raises(ValueError),iso_downloads.official(first):
            pytest.fail('Unsafe redirect')
    assert calls==([first,target] if allowed else [first])


def test_fedora_stable_alias_follows_only_https_archive(monkeypatch):
    source=iso_downloads.CATALOG['virtio'][1]
    archive='https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/archive-virtio/virtio-win-0.1.302-1/'
    calls=[]
    def get(url,**kw):
        calls.append(url)
        if url==source:
            return Response(b'',redirect=archive.replace('https:','http:'))
        return Response(b'<a href="virtio-win-0.1.302.iso">')
    monkeypatch.setattr(iso_downloads.requests,'get',get)
    plan=iso_downloads.resolve('virtio')
    assert calls==[source,archive] and plan['url']==archive+'virtio-win-0.1.302.iso'
    assert plan['sha256'] is None and not plan['published_sha256']


def test_chunk_limit_identity_and_explicit_hash(iso_lab):
    d=iso_lab
    payload=IMAGE.ljust(iso_staging.CHUNK,b'x')
    ident=d.post('uploads',filename='test.iso',size=len(payload)).json['upload_id']
    assert d.chunk(ident,payload+b'x').status_code==413
    assert d.chunk(ident,payload).json['offset']==len(payload)
    assert d.review('upload',storage='local',upload_id=ident,sha256='0'*64).status_code==400
    plan=d.review('upload',storage='local',upload_id=ident,sha256=hashlib.sha256(payload).hexdigest()).json
    assert plan['supplied_sha256']
    assert d.post('uploads/'+ident+'/cancel').status_code==200
    assert d.confirm(plan).status_code==400 and not d.app.run_next_job()

EVAL_URL = ('https://software-static.download.prss.microsoft.com/dbazure/998969d5-f34g-4e03-ac9d-1f9786c66749/'
            '26100.32230.260111-0550.lt_release_svc_refresh_SERVER_EVAL_x64FRE_en-us.iso')


@pytest.mark.parametrize('scenario',['normal','moved','size','hash'])
def test_windows_evaluation_requires_explicit_registration_before_copy(iso_lab,monkeypatch,scenario):
    d=iso_lab
    calls=[]
    def head(url,**kwargs):
        assert not kwargs['allow_redirects']
        if url==iso_downloads.EVALUATION_LINK:
            return Response(b'',EVAL_URL)
        assert url==EVAL_URL
        return Response(IMAGE)
    def get(url,**kwargs):
        assert url==EVAL_URL and not kwargs['allow_redirects']
        calls.append(url)
        return Response(IMAGE+(b'!' if scenario=='size' else b''),'https://example.org' if scenario=='moved' else None)
    monkeypatch.setattr(iso_downloads.requests,'head',head)
    monkeypatch.setattr(iso_downloads.requests,'get',get)
    option=next(row for row in iso_downloads.choices() if row.get('evaluation_page'))
    plan=d.review('download',source=option['id'],storage='local',sha256='0'*64 if scenario=='hash' else SHA).json
    assert plan['evaluation_page']==option['evaluation_page'] and plan['size']==len(IMAGE)
    assert plan['filename'].startswith('Windows-Server-2025-Evaluation') and not plan['published_sha256']
    assert d.confirm(plan).status_code==400 and d.confirm(plan,evaluation_confirmed='true').status_code==400
    assert not calls and not d.app.run_next_job()
    job=d.run(plan,evaluation_confirmed=True)
    assert (job['status']=='succeeded')==(scenario=='normal')
    assert calls==[EVAL_URL] and bool(d.pve.sent)==(scenario=='normal')


@pytest.mark.parametrize('link',[
    EVAL_URL.replace('https:','http:'), EVAL_URL.replace('microsoft.com','microsoft.com.fake.invalid'),
    EVAL_URL.replace('26100','20348'), EVAL_URL+'?sig=signed', EVAL_URL.replace('SERVER_EVAL','SERVER_PROD')])
def test_windows_evaluation_pins_microsoft_publisher_and_server_build(iso_lab,monkeypatch,link):
    def head(url,**kwargs):
        assert url==iso_downloads.EVALUATION_LINK
        return Response(b'',link)
    monkeypatch.setattr(iso_downloads.requests,'head',head)
    assert iso_lab.review('download',source=iso_downloads.SERVER_EVAL,storage='local').status_code==400
    assert not iso_lab.app.run_next_job()
