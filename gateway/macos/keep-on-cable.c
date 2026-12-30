/*
 * Loaded into the programming engine on macOS, which may send the car's
 * link-local addresses (169.254.x.x) over WiFi. Keeps every TCP connection
 * to such an address, and every server on one, on the network connection
 * that has a link-local address. All other traffic is left alone.
 */
#include <arpa/inet.h>
#include <errno.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <string.h>
#include <sys/socket.h>

/* The IPv4 address in a socket address, also when written as IPv6; 0 if none. */
static in_addr_t ipv4_of(const struct sockaddr *to, socklen_t len) {
  in_addr_t ip = 0;
  if (to && to->sa_family == AF_INET && len >= sizeof(struct sockaddr_in)) {
    ip = ((const struct sockaddr_in *)to)->sin_addr.s_addr;
  } else if (to && to->sa_family == AF_INET6 && len >= sizeof(struct sockaddr_in6)) {
    const struct in6_addr *six = &((const struct sockaddr_in6 *)to)->sin6_addr;
    if (IN6_IS_ADDR_V4MAPPED(six)) memcpy(&ip, &six->s6_addr[12], sizeof ip);
  }
  return ip;
}

static int is_link_local(in_addr_t ip) { return IN_LINKLOCAL(ntohl(ip)); }

/* The connection that has the link-local address `own`, or any if own is 0; 0 if none. */
static unsigned cable(in_addr_t own) {
  const unsigned wanted = IFF_UP | IFF_RUNNING | IFF_BROADCAST;
  struct ifaddrs *list;
  unsigned index = 0;
  if (getifaddrs(&list) != 0) return 0;
  for (struct ifaddrs *i = list; i && !index; i = i->ifa_next) {
    if (!i->ifa_addr || i->ifa_addr->sa_family != AF_INET) continue;
    if ((i->ifa_flags & wanted) != wanted) continue;
    in_addr_t ip = ((struct sockaddr_in *)i->ifa_addr)->sin_addr.s_addr;
    if (own ? ip == own : is_link_local(ip)) index = if_nametoindex(i->ifa_name);
  }
  freeifaddrs(list);
  return index;
}

/* Keeps a TCP socket on a connection; does nothing for index 0. */
static void hold(int fd, int family, unsigned index) {
  int type = 0;
  socklen_t len = sizeof type;
  if (!index || getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &len) != 0 || type != SOCK_STREAM) return;
  if (family == AF_INET6)
    setsockopt(fd, IPPROTO_IPV6, IPV6_BOUND_IF, &index, sizeof index);
  else
    setsockopt(fd, IPPROTO_IP, IP_BOUND_IF, &index, sizeof index);
}

static int cable_connect(int fd, const struct sockaddr *to, socklen_t len) {
  int before = errno;
  if (is_link_local(ipv4_of(to, len))) hold(fd, to->sa_family, cable(0));
  errno = before;
  return connect(fd, to, len);
}

static int cable_bind(int fd, const struct sockaddr *at, socklen_t len) {
  int before = errno;
  in_addr_t own = ipv4_of(at, len);
  if (is_link_local(own)) hold(fd, at->sa_family, cable(own));
  errno = before;
  return bind(fd, at, len);
}

/* dyld puts the first function of each pair in place of the second */
__attribute__((used, section("__DATA,__interpose"))) static const struct {
  const void *with, *instead;
} swaps[] = {
    {(const void *)cable_connect, (const void *)connect},
    {(const void *)cable_bind, (const void *)bind},
};
