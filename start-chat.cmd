@echo off
rem Hermes Agent chat server autostart (used by the "Hermes Chat Server" logon task).
cd /d C:\Users\kstep\hermes-agent-chat
node --env-file-if-exists=C:\Users\kstep\hermes-agent-chat\.env --disable-warning=ExperimentalWarning C:\Users\kstep\hermes-agent-chat\server\index.ts