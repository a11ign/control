#!/usr/bin/python
# -*- coding: utf-8 -*-

# Documentation for the PowerShell module of the same name. Ansible requires the pair: the .ps1 is the
# implementation, this is what `ansible-doc` reads and what `check-modules.py` checks a task's arguments against.

from __future__ import absolute_import, division, print_function
__metaclass__ = type

DOCUMENTATION = r"""
module: a11y_copilot
short_description: Evict the Copilot apps, both AppX packages and Win32 installs, and read back that they are gone
description:
- A Copilot window that takes the foreground is what NVDA reads instead of the page under capture.
- Stops every process running from the named apps' install folders, removes the AppX packages for all users,
  removes their provisioned packages, and runs the registered uninstaller of each Win32 install.
- Reads back afterwards and fails, naming what is left, if anything named is still installed, provisioned or
  running.
- Acts on all users, so it needs become.
options:
  packages:
    description:
    - AppX package names to remove and deprovision.
    - An empty list is refused.
    type: list
    elements: str
    required: true
  desktop_apps:
    description:
    - Win32 installs, each named by its key under the Windows Uninstall registry key.
    - An empty list is refused.
    type: list
    elements: str
    required: true
author:
- a11ign
"""

EXAMPLES = r"""
- name: No Copilot app on a worker
  become: true
  a11y.worker.a11y_copilot:
    packages:
    - Microsoft.Copilot
    desktop_apps:
    - Microsoft Copilot
"""

RETURN = r"""
found:
  description: What was present before anything was removed - appx:ID, provisioned:ID or desktop:NAME.
  returned: always
  type: list
actions:
  description: What the run did, or in check mode would do - stop:NAME (PID) or remove:ITEM.
  returned: always
  type: list
processes_stopped:
  description: The processes found running from the apps' install folders, as NAME (PID).
  returned: always
  type: list
notes:
  description: Each uninstaller's exit code, and the error of any removal that failed.
  returned: always
  type: list
"""
