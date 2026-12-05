function proxy_on --description 'Включить HTTP/HTTPS прокси'
    set -gx HTTPS_PROXY http://127.0.0.1:3128
    set -gx HTTP_PROXY http://127.0.0.1:3128
    set -gx NO_PROXY localhost,127.0.0.1,::1
end
