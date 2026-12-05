function proxy_off --description 'Выключить HTTP/HTTPS прокси'
    set -e HTTPS_PROXY HTTP_PROXY NO_PROXY
end
