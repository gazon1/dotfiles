function pcmd --description 'cmd --yolo через локальный прокси'
    proxy_on; and env CMD_ZDR=0 npx cmd --yolo $argv
end
