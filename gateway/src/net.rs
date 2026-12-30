//! This computer's network connections. A car is searched on each of them
//! and reached through the one it answered on: left to itself, the system
//! may send a car's address range over WiFi instead of the cable.

use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
#[cfg(unix)]
use std::num::NonZeroU32;

use tokio::net::{TcpSocket, TcpStream, UdpSocket};

/// A network connection of this computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Interface {
    /// this computer's address on it
    pub address: Ipv4Addr,
    /// the system's number for it
    #[cfg(unix)]
    index: NonZeroU32,
}

impl Interface {
    /// Keeps a socket's traffic on this connection. Binding the socket to
    /// `address` is enough where the system refuses this.
    #[cfg(unix)]
    fn hold(&self, socket: socket2::SockRef<'_>) {
        let _ = socket.bind_device_by_index_v4(Some(self.index));
    }

    /// A UDP socket that searches this connection only.
    pub fn udp(&self) -> io::Result<UdpSocket> {
        let socket = std::net::UdpSocket::bind((self.address, 0))?;
        socket.set_nonblocking(true)?;
        #[cfg(unix)]
        self.hold(socket2::SockRef::from(&socket));
        UdpSocket::from_std(socket)
    }

    /// Opens a TCP connection through this connection only.
    pub async fn connect(&self, to: SocketAddr) -> io::Result<TcpStream> {
        let socket = TcpSocket::new_v4()?;
        #[cfg(unix)]
        self.hold(socket2::SockRef::from(&socket));
        socket.bind((self.address, 0).into())?;
        socket.connect(to).await
    }
}

/// Whether a car can be behind an address of this computer.
fn local(address: Ipv4Addr) -> bool {
    address.is_private() || address.is_link_local()
}

/// The connections a car can be on, in the system's order.
#[cfg(unix)]
pub async fn interfaces() -> Vec<Interface> {
    let mut found = Vec::new();
    let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `list` when it returns 0
    if unsafe { libc::getifaddrs(&mut list) } != 0 {
        return found;
    }
    let wanted = (libc::IFF_UP | libc::IFF_BROADCAST) as libc::c_uint;
    let mut at = list;
    // SAFETY: the entries stay valid until freeifaddrs, and an address of
    // family AF_INET is a sockaddr_in
    unsafe {
        while let Some(entry) = at.as_ref() {
            at = entry.ifa_next;
            if entry.ifa_flags & wanted != wanted
                || entry.ifa_addr.is_null()
                || i32::from((*entry.ifa_addr).sa_family) != libc::AF_INET
            {
                continue;
            }
            let raw = std::ptr::read_unaligned(entry.ifa_addr.cast::<libc::sockaddr_in>());
            let address = Ipv4Addr::from(u32::from_be(raw.sin_addr.s_addr));
            let index = NonZeroU32::new(libc::if_nametoindex(entry.ifa_name));
            if let (true, Some(index)) = (local(address), index) {
                found.push(Interface { address, index });
            }
        }
        libc::freeifaddrs(list);
    }
    found
}

/// The connections a car can be on, in the system's order.
#[cfg(windows)]
pub async fn interfaces() -> Vec<Interface> {
    // Windows answers an empty name with this computer's own addresses
    let Ok(own) = tokio::net::lookup_host(("", 0)).await else {
        return Vec::new();
    };
    own.filter_map(|at| match at.ip() {
        IpAddr::V4(address) if local(address) => Some(Interface { address }),
        _ => None,
    })
    .collect()
}

/// The connection to reach a car through: the one it answered on while that
/// is still there, else for a link-local car the first that has a link-local
/// address. None leaves the choice to the system.
pub fn way_to(car: IpAddr, answered: Option<Interface>, now: &[Interface]) -> Option<Interface> {
    answered.filter(|i| now.contains(i)).or_else(|| {
        let link_local = matches!(car, IpAddr::V4(a) if a.is_link_local());
        now.iter()
            .find(|i| link_local && i.address.is_link_local())
            .copied()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(address: [u8; 4], _index: u32) -> Interface {
        Interface {
            address: address.into(),
            #[cfg(unix)]
            index: NonZeroU32::new(_index).unwrap(),
        }
    }

    #[test]
    fn a_car_is_reached_where_it_answered() {
        let (wifi, first, second) = (
            at([10, 0, 0, 9], 1),
            at([169, 254, 1, 1], 2),
            at([169, 254, 2, 2], 3),
        );
        let car = "169.254.7.7".parse().unwrap();
        let now = [wifi, first, second];
        assert_eq!(way_to(car, Some(second), &now), Some(second));
        // the cable it answered on is gone, or it never answered
        assert_eq!(way_to(car, Some(second), &[wifi, first]), Some(first));
        assert_eq!(way_to(car, None, &now), Some(first));
        assert_eq!(way_to(car, None, &[wifi]), None);
        assert_eq!(way_to("10.0.0.5".parse().unwrap(), None, &now), None);
    }
}
