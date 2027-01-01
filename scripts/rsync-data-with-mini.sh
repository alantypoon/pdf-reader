#!/usr/bin/env bash
set -euo pipefail

rsync -avz --progress mini:/var/www/html/pdf-reader/data/ /var/www/html/pdf-reader/data/

rsync -avz --progress mini:/var/www/html/video-tutor/subjects/ /var/www/html/video-tutor/subjects/
