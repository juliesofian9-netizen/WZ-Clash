// Receive the VPN descriptor on a private local socket, then replace this
// process with the pinned mobile build of Mihomo from nativeLibraryDir.
#define _GNU_SOURCE
#include <stddef.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <signal.h>
#include <fcntl.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc != 5 || getppid() <= 1) return 1;
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() <= 1) return 2;
    if (strcmp(argv[1], "-") != 0) {
        struct sockaddr_un addr = {.sun_family = AF_UNIX};
        size_t n = strlen(argv[1]);
        if (n >= sizeof(addr.sun_path)) return 3;
        memcpy(addr.sun_path+1, argv[1], n);
        int sock = socket(AF_UNIX, SOCK_STREAM|SOCK_CLOEXEC, 0);
        if (sock < 0 || connect(sock,(struct sockaddr *)&addr,offsetof(struct sockaddr_un,sun_path)+1+n)) return 4;
        char b;
        struct iovec iov = {&b,1};
        union {struct cmsghdr hdr;char buf[CMSG_SPACE(sizeof(int))];} control;
        struct msghdr msg = {.msg_iov=&iov,.msg_iovlen=1,.msg_control=control.buf,.msg_controllen=sizeof(control.buf)};
        if (recvmsg(sock,&msg,0)!=1 || (msg.msg_flags&MSG_CTRUNC)) return 5;
        struct cmsghdr *h=CMSG_FIRSTHDR(&msg);
        if (!h || h->cmsg_type!=SCM_RIGHTS || h->cmsg_level!=SOL_SOCKET || h->cmsg_len!=CMSG_LEN(sizeof(int))) return 6;
        int fd;
        memcpy(&fd,CMSG_DATA(h),sizeof(fd));
        close(sock);
        if (fd!=3) {
            close(3);
            if (fcntl(fd,F_DUPFD,3)!=3) return 7;
            close(fd);
        }
    }
    execl(argv[2],argv[2],"-d",argv[3],"-f",argv[4],(char*)NULL);
    return 8;
}
