#!/usr/bin/env node
'use strict';
require('../skills/mind-skill/scripts/mind.cjs').main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
