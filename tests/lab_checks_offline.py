"""Run local readiness plays in a network-isolated test image, with a loopback-only website."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

import yaml

sys.path.insert(0, '/app')
import lab_checks


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        visits.append(self.path)
        status = {'/ok':200, '/redirect':302}.get(self.path, 503)
        self.send_response(status)
        if status == 302:
            self.send_header('Location', '/ok')
        self.end_headers()

    def log_message(self,*args):
        pass


def exercise(path, dns):
    web, = lab_checks.steps('web','linux')
    web['ansible.builtin.uri']['url'] = 'http://127.0.0.1:' + str(server.server_port) + path
    steps = [web]
    for key in ('service:nginx','postgres','mariadb','dns'):
        step, = lab_checks.steps(key,'linux')
        command = step['ansible.builtin.command']
        stub = root/command['argv'][0]
        stub.write_text('#!/bin/sh\n' + (f'echo {dns}' if key=='dns' else 'exit 0') + '\n')
        stub.chmod(0o700)
        command['argv'][0] = str(stub)
        steps.append(step)
    for step in steps:
        step.update(no_log=True,retries=1,delay=0)
    playbook = root / 'check.yml'
    playbook.write_text(yaml.safe_dump([dict(hosts='localhost',connection='local',
                                             gather_facts=False, tasks=steps)]))
    return subprocess.run(['ansible-playbook','-i','localhost,',str(playbook)],
                          capture_output=True,text=True,timeout=60)


visits = []
with tempfile.TemporaryDirectory() as folder, HTTPServer(('127.0.0.1',0),Site) as server:
    root = Path(folder)
    thread = threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    try:
        result = exercise('/ok','127.0.0.1')
        assert result.returncode == 0 and 'changed=0' in result.stdout,(result.stdout,result.stderr)
        assert visits == ['/ok'], visits
        visits.clear()
        assert exercise('/redirect','127.0.0.1').returncode
        assert visits and set(visits) == {'/redirect'}, visits
        assert exercise('/ok','192.0.2.10').returncode
    finally:
        server.shutdown()
        thread.join()
print('Local readiness checks passed, including rejected redirects and incorrect DNS answers.')
